/**
 * LIVE, read-only check against the real Constant Contact account.
 *
 * Never in CI and never in the default suites: it runs only through
 * `npm run test:ctct:live`, which sets CTCT_INTEGRATION=1, with the real
 * configuration in `.env.test.local` (gitignored). It authenticates through the
 * real token manager and the real encrypted store — so a rotated refresh token
 * is persisted, never lost in a throwaway double — and then only READS:
 *
 *   GET /v3/contact_lists/{CTCT_LIST_ID}           → exact id and name
 *   GET /v3/contact_lists?status=active (paginated) → the id is active
 *
 * No contact, list, campaign or setting is written. A live signup test needs a
 * separate authorization, a controlled consenting address, and a prior review of
 * the account's automatic e-mails (docs/constant-contact.md).
 */
import { afterAll, describe, expect, it } from 'vitest'
import { isOk } from '@common/utils/result'
import { env } from '@config/env/index'
import { prisma } from '@infra/database/prisma'
import { closeAllRedisConnections } from '@infra/redis/clients/clients'
import { resolveConstantContactConfig } from './constant-contact-config'
import { CTCT_EXPECTED_LIST_NAME } from './constant-contact-list-preflight'
import { makeConstantContactProvider } from '@modules/marketing/factories/make-marketing-signup-runtime'

const live = process.env.CTCT_INTEGRATION === '1'

describe.skipIf(!live)('Constant Contact — live, read-only', () => {
  afterAll(async () => {
    await closeAllRedisConnections()
    await prisma.$disconnect()
  })

  it('reads the configured ApologetIA list and finds it active', async () => {
    // The default suites point these at an unroutable host (.env.test); live means the real hosts.
    env.CTCT_API_BASE_URL = undefined
    env.CTCT_AUTH_TOKEN_URL = undefined
    const resolution = resolveConstantContactConfig(env)
    if (resolution.state !== 'enabled') {
      throw new Error(`Live check needs CTCT_ENABLED=1 and a valid config: ${JSON.stringify(resolution)}`)
    }
    const { tokens, api } = makeConstantContactProvider(resolution.config)

    const token = await tokens.getAccessToken()
    expect(isOk(token)).toBe(true)
    if (!isOk(token)) return

    const list = await api.getList(token.value, resolution.config.listId)
    expect(isOk(list) && list.value).toEqual({ listId: resolution.config.listId, name: CTCT_EXPECTED_LIST_NAME })

    const active = await api.isListActive(token.value, resolution.config.listId)
    expect(isOk(active) && active.value).toBe(true)
  })
})
