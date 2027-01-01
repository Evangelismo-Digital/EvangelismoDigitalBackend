/**
 * LIVE check of the two e-mail providers, with the real settings of this machine's `.env`.
 *
 * Never in CI and never in the default suites: it runs only through `npm run test:mail:live`.
 * It SENDS TWO REAL E-MAILS, both marked as a test: one through Brevo to MAIL_LIVE_RECIPIENT
 * (one credit of the daily quota) and one through the Cloudflare relay to the staff. Everything
 * else here is refused by the provider and sends nothing. No database and no Redis are needed.
 *
 * What it proves is what the fake providers of the other suites only assume: that the real
 * answers mean what `MailProviderError` says they mean.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parse } from 'dotenv'
import { describe, expect, it } from 'vitest'
import { BrevoMailSender } from './brevo-mail-sender'
import { CloudflareWorkerMailSender } from './cloudflare-worker-mail-sender'
import { type SendMailRequest, STAFF_LIST } from './interfaces/mail-sender.interface'

const live = process.env.MAIL_LIVE === '1'
// Not `env`: the suites run with `.env.test`, whose addresses lead nowhere on purpose.
const settings: Record<string, string | undefined> = live ? parse(readFileSync('.env')) : {}

function setting(name: string): string {
  const value = settings[name]
  if (!value) throw new Error(`The live check needs ${name} in .env`)
  return value
}

const brevo = (apiKey = setting('BREVO_API_KEY')) =>
  new BrevoMailSender({
    apiKey,
    senderEmail: setting('BREVO_SENDER_EMAIL'),
    senderName: 'ApologetIA (teste)',
    apiBaseUrl: 'https://api.brevo.com',
    timeoutMs: 15_000,
    circuitBreaker: {
      enabled: false,
      failureThreshold: 0.5,
      samplingWindowMs: 60_000,
      minThroughput: 2,
      halfOpenAfterMs: 30_000,
    },
  })

const relay = (secret = setting('CLOUDFLARE_EMAIL_NOTIFY_SECRET')) =>
  new CloudflareWorkerMailSender({
    endpointUrl: setting('CLOUDFLARE_EMAIL_NOTIFY_URL'),
    secret,
    senderEmail: setting('BREVO_SENDER_EMAIL'),
    timeoutMs: 15_000,
  })

const mail = (to: string): SendMailRequest => ({
  to,
  subject: '[TESTE] Verificação do envio de e-mails do ApologetIA',
  message: 'Teste automático do envio de e-mails. Pode ignorar esta mensagem.',
  html: '<p>Teste automático do envio de e-mails. Pode ignorar esta mensagem.</p>',
})

describe.skipIf(!live)('Brevo, for real', () => {
  it('accepts an e-mail, and refuses the same one a second time', async () => {
    const request = { ...mail(setting('MAIL_LIVE_RECIPIENT')), idempotencyKey: randomUUID() }

    expect((await brevo().send(request)).messageId).toMatch(/^<.+@.+>$/)

    await expect(brevo().send(request)).rejects.toMatchObject({ kind: 'duplicate' })
  })

  it('says an address that is not one will never be accepted', async () => {
    await expect(brevo().send(mail('isto-nao-e-um-endereco'))).rejects.toMatchObject({ kind: 'rejected' })
  })

  it('says a wrong key is for us to fix', async () => {
    await expect(brevo('xkeysib-wrong').send(mail('ninguem@example.com'))).rejects.toMatchObject({ kind: 'refused' })
  })

  it('has the webhook registered for the four notices that stop an address', async () => {
    const response = await fetch('https://api.brevo.com/v3/webhooks?type=transactional', {
      headers: { 'api-key': setting('BREVO_API_KEY') },
    })
    const { webhooks = [] } = (await response.json()) as { webhooks?: { url: string; events: string[] }[] }
    const ours = webhooks.filter(({ url }) => url.endsWith('/webhooks/brevo'))

    expect(ours.map(({ events }) => [...events].sort())).toEqual([['blocked', 'hardBounce', 'invalid', 'spam']])
  })
})

describe.skipIf(!live)('the Cloudflare relay, for real', () => {
  it('sends an e-mail to the staff', async () => {
    expect((await relay().send(mail(STAFF_LIST))).messageId).not.toBe('')
  })

  it('says a wrong secret is for us to fix', async () => {
    await expect(relay('not-the-secret').send(mail(STAFF_LIST))).rejects.toMatchObject({ kind: 'refused' })
  })
})
