import { describe, expect, it, vi } from 'vitest'
import {
  reportConstantContactConfig,
  resolveConstantContactConfig,
  resolveMarketingListId,
} from './constant-contact-config'

const LIST = '0b5f8a52-1d0e-4c55-9a3e-2f6b7d1c9e40'
const KEY = Buffer.alloc(32, 7).toString('base64')

const complete = {
  CTCT_ENABLED: '1',
  CTCT_CLIENT_ID: 'api-key',
  CTCT_CLIENT_SECRET: 'client-secret',
  CTCT_REFRESH_TOKEN: 'seed-refresh-token',
  CTCT_LIST_ID: LIST,
  CTCT_TOKEN_ENCRYPTION_KEY: KEY,
}

describe('resolveConstantContactConfig', () => {
  it('is disabled by default, without a warning', () => {
    expect(resolveConstantContactConfig({})).toEqual({ state: 'disabled' })
  })

  it.each(['0', 'true', 'yes', ' 1x', ''])('treats CTCT_ENABLED=%j as disabled', (value) => {
    expect(resolveConstantContactConfig({ ...complete, CTCT_ENABLED: value })).toEqual({ state: 'disabled' })
  })

  it('is enabled with a complete configuration', () => {
    expect(resolveConstantContactConfig(complete)).toEqual({
      state: 'enabled',
      config: {
        clientId: 'api-key',
        clientSecret: 'client-secret',
        refreshTokenSeed: 'seed-refresh-token',
        listId: LIST,
        encryptionKey: Buffer.alloc(32, 7),
      },
    })
  })

  it('accepts a missing refresh-token seed: the stored token is checked by the worker preflight', () => {
    const result = resolveConstantContactConfig({ ...complete, CTCT_REFRESH_TOKEN: undefined })
    expect(result).toMatchObject({ state: 'enabled', config: { refreshTokenSeed: undefined } })
  })

  it('names every missing or invalid setting, without echoing any value', () => {
    const result = resolveConstantContactConfig({
      CTCT_ENABLED: '1',
      CTCT_CLIENT_SECRET: '   ',
      CTCT_LIST_ID: 'ApologetIA',
      CTCT_TOKEN_ENCRYPTION_KEY: Buffer.alloc(16).toString('base64'),
    })

    expect(result).toEqual({
      state: 'misconfigured',
      problems: [
        'CTCT_CLIENT_ID is missing',
        'CTCT_CLIENT_SECRET is missing',
        'CTCT_LIST_ID is not a UUID',
        'CTCT_TOKEN_ENCRYPTION_KEY must be 32 bytes, base64-encoded',
      ],
    })
    expect(JSON.stringify(result)).not.toContain('ApologetIA')
  })

  it('reports a missing encryption key by name', () => {
    const result = resolveConstantContactConfig({ ...complete, CTCT_TOKEN_ENCRYPTION_KEY: undefined })
    expect(result).toEqual({ state: 'misconfigured', problems: ['CTCT_TOKEN_ENCRYPTION_KEY is missing'] })
  })

  it.each([' 1', '1 ', '\t1\n'])('treats CTCT_ENABLED=%j as enabled once trimmed', (value) => {
    expect(resolveConstantContactConfig({ ...complete, CTCT_ENABLED: value })).toMatchObject({ state: 'enabled' })
  })

  it.each([undefined, '   '])('reports an absent list id (%j) as missing, not as malformed', (value) => {
    const result = resolveConstantContactConfig({ ...complete, CTCT_LIST_ID: value })
    expect(result).toEqual({ state: 'misconfigured', problems: ['CTCT_LIST_ID is missing'] })
  })

  it('trims surrounding whitespace from credentials', () => {
    const result = resolveConstantContactConfig({ ...complete, CTCT_CLIENT_ID: '  api-key \n' })
    expect(result).toMatchObject({ state: 'enabled', config: { clientId: 'api-key' } })
  })
})

describe('resolveMarketingListId', () => {
  it('returns the configured list id, lowercased, even while sync is disabled', () => {
    expect(resolveMarketingListId({ CTCT_LIST_ID: ` ${LIST.toUpperCase()} ` })).toBe(LIST)
  })

  it.each([undefined, '', 'ApologetIA', '0b5f8a52-1d0e-4c55-9a3e'])('returns null for %j', (value) => {
    expect(resolveMarketingListId({ CTCT_LIST_ID: value })).toBeNull()
  })
})

describe('reportConstantContactConfig', () => {
  const logger = () => ({ info: vi.fn(), warn: vi.fn() })

  it('warns exactly once, naming the settings at fault and the consequence', () => {
    const log = logger()

    reportConstantContactConfig({ state: 'misconfigured', problems: ['CTCT_LIST_ID is not a UUID'] }, log)

    expect(log.warn).toHaveBeenCalledTimes(1)
    const [fields, message] = log.warn.mock.calls[0] as [Record<string, unknown>, string]
    expect(fields).toEqual({ problems: ['CTCT_LIST_ID is not a UUID'] })
    expect(message).toContain('desativada')
    expect(message).toContain('formulário continua')
  })

  it('logs the enabled state without any credential', () => {
    const log = logger()

    reportConstantContactConfig(resolveConstantContactConfig(complete), log)

    expect(log.warn).not.toHaveBeenCalled()
    expect(JSON.stringify(log.info.mock.calls)).not.toMatch(/client-secret|seed-refresh-token|api-key/)
    expect(log.info).toHaveBeenCalledWith({ listId: LIST }, expect.stringContaining('ativa'))
  })

  it('says nothing alarming when the integration is simply off', () => {
    const log = logger()

    reportConstantContactConfig({ state: 'disabled' }, log)

    expect(log.warn).not.toHaveBeenCalled()
    expect(log.info).toHaveBeenCalledTimes(1)
    expect(log.info).toHaveBeenCalledWith(
      {},
      'Constant Contact desligada (CTCT_ENABLED≠1): nenhuma chamada ao provedor',
    )
  })
})
