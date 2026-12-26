# Constant Contact: signup to the "ApologetIA" list

When someone sends `POST /forms/submit-form` **and ticks the opt-in box**, the worker
signs them up to the Constant Contact list **ApologetIA**. Nothing else is ever
written to Constant Contact, and the form never waits for it.

**The idea:** write it down first, deliver it later, retry until it works. The
signup is saved in Postgres together with the form. The worker delivers it when it
can. BullMQ only rings the worker, so losing Redis loses nothing.

|                   |                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Opt-in field      | `marketingOptIn`. **Only the JSON boolean `true`** opts in; anything else is no signup and leaves the form unaffected. An empty box never unsubscribes. |
| Consent text      | version `2026-12-v1` (`src/modules/marketing/constants/consent.ts`), matching the checkbox in the frontend                                              |
| Proof             | `form_submissions.marketing_opt_in` and `marketing_opt_in_at`. They stay after the signup is erased.                                                    |
| Tray              | `marketing_consents`: only signups being delivered, or finished recently                                                                                |
| Who calls         | the **worker** only (`src/worker.ts`)                                                                                                                   |
| Endpoint          | `POST https://api.cc.email/v3/contacts/sign_up_form` with the address, names when given, and the list                                                   |
| Returning visitor | Still 409, but the opt-in is saved on their existing form and delivered                                                                                 |

## Life of a signup

| Status       | Meaning                                                     | Kept for                      |
| ------------ | ----------------------------------------------------------- | ----------------------------- |
| `PENDING`    | waiting for `next_attempt_at`                               | until delivered               |
| `PROCESSING` | on loan to a worker until `lease_until` (2 minutes)         | until delivered               |
| `SUCCEEDED`  | on the list                                                 | 24 hours                      |
| `SUPERSEDED` | dropped: a newer opt-in, or an unsubscribe after the opt-in | 24 hours                      |
| `DEAD`       | gave up; an alert was sent                                  | 30 days, in case you retry it |

A worker borrows a signup in one database step that also counts the try, so two
workers never get the same one and a crash cannot hide a try. If the worker dies,
the loan ends and another takes over.

### Before every signup call

The worker looks the person up first, so a late try never puts someone back who has
since unsubscribed:

| In Constant Contact                                     | What happens                                    |
| ------------------------------------------------------- | ----------------------------------------------- |
| Not a contact, or not on the list                       | signed up                                       |
| Already on the list                                     | `SUCCEEDED/already_on_list`, no call            |
| Unsubscribed **after** opting in, or at an unknown time | `SUPERSEDED/unsubscribed_after_opt_in`, no call |
| Unsubscribed **before** opting in                       | signed up: the newer decision wins              |

Constant Contact always asks a returning unsubscriber to confirm by e-mail
(`pending_confirmation`), even with confirmation e-mails turned off. The signup counts
as succeeded and is not sent again.

### When something goes wrong

| What happened                                         | What the worker does                                    | Counts as a try |
| ----------------------------------------------------- | ------------------------------------------------------- | --------------- |
| Constant Contact is down, slow or answers oddly       | waits 30 s, 2 min, 8 min, 32 min, 2 h, then 6 h (±20 %) | yes             |
| The worker died                                       | another takes over when the loan ends                   | yes             |
| 18 tries failed (about 3 days)                        | `DEAD/tries_exhausted`                                  |                 |
| Address or request refused (4xx)                      | `DEAD/validation_rejected` at once                      |                 |
| `CTCT_LIST_ID` changed since the opt-in               | `DEAD/list_changed`: never sent to another list         |                 |
| 5 failures in a row, across all workers               | pauses the queue 1 min, doubling up to 15               |                 |
| Too many requests (429)                               | pauses the queue for as long as they ask                | no              |
| Daily limit reached                                   | pauses the queue until 00:00 UTC                        | no              |
| Credentials refused, or wrong list                    | pauses the queue 1 h at a time, and alerts              | no              |
| Worker shutting down, Redis down, token being renewed | puts the signup back                                    | no              |

Delivery is "at least once". A repeated call updates the same contact, so it is harmless.

### Load

Limits belong to the queue, not to each worker: **more workers never means more load.**

- `MARKETING_SIGNUP_GLOBAL_CONCURRENCY` (1): signups at the same time.
- `MARKETING_SIGNUP_MAX_PER_SECOND` (1): about 3,600 signups per hour.
- 4 requests per second and 10,000 per day, Constant Contact's own limits, counted in
  Redis. A signup uses 2 requests, so about 5,000 per day. With Redis down nothing is sent.
- At most 200 jobs in Redis. The rest wait in Postgres.

**When Redis restarts,** it forgets everything. The worker writes the schedules and these
limits again as soon as it reconnects, and the 5-minute sweep rings again for any signup
that is due. Nobody has to restart anything.

## Settings

Real values go in the server's `.env`, never in git. `.env.example` describes each one.

| Variable                                                       | Meaning                                                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `CTCT_ENABLED`                                                 | `1` turns delivery on. Anything else: opt-ins are saved and wait.                           |
| `CTCT_CLIENT_ID`, `CTCT_CLIENT_SECRET`                         | the app's API key and secret                                                                |
| `CTCT_LIST_ID`                                                 | id of the list named exactly `ApologetIA`. Without it, opt-ins are not queued for delivery. |
| `CTCT_TOKEN_ENCRYPTION_KEY`                                    | 32 random bytes in base64, one per environment. Encrypts the tokens in the database.        |
| `CTCT_REFRESH_TOKEN`                                           | first token of an environment, or its replacement after a new approval                      |
| `CTCT_REDIRECT_URI`                                            | used only by `npm run ctct:auth`; must be registered in the app                             |
| `FORMS_NOTIFICATION_EMAILS_ENABLED`                            | `false`: Web3Forms already sends the form's e-mails                                         |
| `CTCT_INTEGRATION`, `CTCT_API_BASE_URL`, `CTCT_AUTH_TOKEN_URL` | tests only. Leave empty.                                                                    |

With `CTCT_ENABLED=1` and a missing or invalid value, only this integration turns off.
The log names the setting, never its value, and `MarketingQueueBlocked` fires.

## Tokens

The worker renews them by itself, about once a day, an hour before they expire and
whether or not anyone signs up. They are stored encrypted and shared by all workers.

A person is needed only if the approval is revoked, the app's secret is replaced, or
delivery stays off for 180 days. Signups wait meanwhile.

**Approving the app**, on a computer with a browser:

1. In the developer portal, create an app with **Authorization Code Flow** and **Long
   Lived Refresh Tokens**, and register `CTCT_REDIRECT_URI`. New apps are private: only
   the login that created the app can approve it, so use the one that owns the account.
2. Fill in the `CTCT_*` settings in `.env`.
3. Run `npm run ctct:auth`, open the address it prints and click Allow. The token is
   saved encrypted and the queue reopens. Nothing secret is shown. If it says the port of
   `CTCT_REDIRECT_URI` is in use, choose another one, in the app **and** in `.env`.

`npm run ctct:auth -- --reveal` shows the token once instead of saving it, to take it to
another environment. Never paste it into a chat, ticket or commit.

> The database test suites clear the token table of the **local** database. With
> `CTCT_REFRESH_TOKEN` in `.env` the worker starts again from it; without it, run
> `npm run ctct:auth` again.

## First deployment to the VPS

1. In the server's `.env`: `CTCT_CLIENT_ID`, `CTCT_CLIENT_SECRET`, `CTCT_LIST_ID` and a
   **new** encryption key:
   `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
2. On your computer, `npm run ctct:auth -- --reveal`, and put the result in the server's
   `.env` as `CTCT_REFRESH_TOKEN`.
3. Set `CTCT_ENABLED=1` and deploy. The migrator creates the tables.
4. Look for `Constant Contact ativa` in the worker's log, then sign up an address of yours.

If the server was already running: `docker compose -f docker-compose.prod.yml up -d --force-recreate fastify-worker`.

**A second worker**, to take over if one dies:
`docker compose -f docker-compose.prod.yml up -d --scale fastify-worker=2`.

## Operating the queue

On the server: `docker compose -f docker-compose.prod.yml exec fastify-worker node dist/marketing-queue.js <action>`.
Locally: `npm run marketing:queue -- <action>`. It never shows an address.

| Action                     | Effect                                                                     |
| -------------------------- | -------------------------------------------------------------------------- |
| `list [status]`            | whether the queue is open, and the first 50 signups                        |
| `retry <id>`, `retry-dead` | dead signups go back to waiting with 18 new tries and the same opt-in date |
| `pause`                    | nothing is delivered until `resume`, even after a restart                  |
| `resume`                   | ends every pause, including automatic ones                                 |

**To stop everything now:** `pause`. To turn the integration off, empty `CTCT_ENABLED` and
recreate the worker. Opt-ins keep being saved either way, and are delivered later.

Prometheus shows the state of the queue at most 5 minutes late: each worker reads it from
the database once every 5 minutes. `list` always reads it now.

### When an alert arrives

| Alert                            | What to do                                                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `MarketingQueueBlocked`          | See the reason below, fix it, then `resume`. Without it the queue tries again within the hour.                 |
| `ConstantContactTokenNotRenewed` | Look in the worker's log for why renewals fail. You have until the current token expires (at most 24 h).       |
| `MarketingSignupDied`            | `list dead`. `validation_rejected`: usually a bad address, leave it. Otherwise fix the cause and `retry-dead`. |
| `MarketingSignupOverdue`         | The queue is open but nobody delivers: check the worker and Redis.                                             |
| `MarketingQueueForgottenPaused`  | Someone ran `pause` over 24 hours ago: `resume`.                                                               |

| Reason                                                    | Fix                                                                                                                              |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `invalid_grant`, `missing_refresh_token`                  | Approve again. On the server: `ctct:auth -- --reveal` on your computer, new `CTCT_REFRESH_TOKEN`, recreate the worker, `resume`. |
| `invalid_client`                                          | `CTCT_CLIENT_ID` or `CTCT_CLIENT_SECRET` is wrong or was replaced                                                                |
| `token_store_unreadable`                                  | `CTCT_TOKEN_ENCRYPTION_KEY` changed. Put the old one back, or run `delete from constant_contact_credentials;` and approve again. |
| `target_mismatch`, `target_not_found`, `target_forbidden` | `CTCT_LIST_ID` is not the active list named exactly `ApologetIA`, or the app cannot see it                                       |
| `unauthorized`, `token_request_rejected`                  | Constant Contact refuses a fresh token: check the app in the portal, then approve again                                          |
| `misconfigured`                                           | A `CTCT_*` setting is missing or invalid; the worker's log names it. Recreate the worker.                                        |

### Did a signup arrive?

In Constant Contact, search the address and check its **list** and, separately, its
**permission** (`explicit`, `pending_confirmation`, `unsubscribed`).

## Known limits

- A few milliseconds pass between the lookup and the signup call. Someone who
  unsubscribes exactly then is signed up again. Constant Contact offers no way to close this.
- Opt-in and unsubscribe dates come from different clocks, the server's and Constant
  Contact's. Keep the server's clock synchronized (NTP): if it runs 20 seconds ahead, someone
  who unsubscribes within 20 seconds of opting in could still be signed up.
- An address over 50 characters is not signed up: the endpoint does not accept it.

## Tests

| What                                                                                           | Command                                                                            |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Rules, queue, worker, command                                                                  | `npx vitest run --project unit-marketing --project unit-constant-contact-provider` |
| Stores on Postgres                                                                             | `npm run test:integration:repositories`                                            |
| Form to list, failures, and the storm (500 signups, 4 workers) against a fake Constant Contact | `npx vitest run --project e2e src/modules/marketing`                               |
| Real account, read-only, never in CI                                                           | `npm run test:ctct:live`                                                           |

The suites cannot reach the real Constant Contact: `.env.test` blanks the credentials and
points its addresses at a host that does not exist.
