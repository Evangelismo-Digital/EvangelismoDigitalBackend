import { describe, expect, it, vi, afterEach } from 'vitest'
import { err, isOk } from '@common/utils/result'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { logger } from '@infra/logger'
import { InMemoryMarketingConsentRepository } from '@modules/marketing/repositories/in-memory-marketing-consent.repository'
import { MarketingConsentRecorder } from './marketing-consent-recorder.service'
import { MARKETING_CONSENT_TEXT_VERSION, MARKETING_CONSENT_SOURCE_FORMS } from '@modules/marketing/constants/consent'

const LIST = '0b5f8a52-1d0e-4c55-9a3e-2f6b7d1c9e40'

function setup(listId: string | null = LIST) {
  const repository = new InMemoryMarketingConsentRepository()
  const formSubmissionId = 7
  return { repository, formSubmissionId, recorder: new MarketingConsentRecorder(repository, listId) }
}

const form = { marketingOptIn: true, email: 'maria@example.com', name: 'Maria', lastName: 'Souza' }

describe('MarketingConsentRecorder', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('records an explicit opt-in against the configured list, with source and text version', async () => {
    const { repository, formSubmissionId, recorder } = setup()

    const result = await recorder.record(formSubmissionId, form)

    expect(isOk(result) && result.value).toEqual({
      publicId: repository.items[0].publicId,
      nextAttemptAt: repository.items[0].nextAttemptAt,
    })
    expect(repository.items).toHaveLength(1)
    expect(repository.items[0]).toMatchObject({
      formSubmissionId,
      email: 'maria@example.com',
      firstName: 'Maria',
      lastName: 'Souza',
      listId: LIST,
      source: MARKETING_CONSENT_SOURCE_FORMS,
      consentTextVersion: MARKETING_CONSENT_TEXT_VERSION,
      status: 'PENDING',
    })
  })

  it('pins the consent to the forms source code the operators filter on', async () => {
    const { repository, formSubmissionId, recorder } = setup()

    await recorder.record(formSubmissionId, form)

    expect(repository.items[0].source).toBe('forms.submit-form')
  })

  it.each([
    ['no opt-in', { ...form, marketingOptIn: undefined }, 'no_opt_in'],
    ['the string "true"', { ...form, marketingOptIn: 'true' }, 'no_opt_in'],
    ['an address over 50 characters', { ...form, email: `${'a'.repeat(39)}@example.com` }, 'email_too_long'],
  ])('records nothing for %s, logging only the reason code', async (_label, input, reason) => {
    const { repository, formSubmissionId, recorder } = setup()
    const debug = vi.spyOn(logger, 'debug').mockImplementation(() => undefined)

    const result = await recorder.record(formSubmissionId, input)

    expect(isOk(result) && result.value).toBeNull()
    expect(repository.items).toHaveLength(0)
    expect(debug).toHaveBeenCalledExactlyOnceWith({ reason }, 'Opt-in de marketing não registrado')
  })

  it('records nothing when no valid list is configured, logging why', async () => {
    const { repository, formSubmissionId, recorder } = setup(null)
    const debug = vi.spyOn(logger, 'debug').mockImplementation(() => undefined)

    const result = await recorder.record(formSubmissionId, form)

    expect(isOk(result) && result.value).toBeNull()
    expect(repository.items).toHaveLength(0)
    expect(debug).toHaveBeenCalledExactlyOnceWith(
      { reason: 'list_not_configured' },
      'Opt-in de marketing não registrado',
    )
  })

  it('stores the normalised address, and no name it would not send', async () => {
    const { repository, formSubmissionId, recorder } = setup()

    await recorder.record(formSubmissionId, {
      ...form,
      email: ' Maria@Example.com ',
      name: '  ',
      lastName: 'S'.repeat(51),
    })

    expect(repository.items[0].email).toBe('maria@example.com')
    expect(repository.items[0]).not.toHaveProperty('firstName')
    expect(repository.items[0]).not.toHaveProperty('lastName')
  })

  it('propagates a persistence failure instead of hiding it', async () => {
    const { repository, formSubmissionId, recorder } = setup()
    const failure = err(new DatabaseQueryError())
    vi.spyOn(repository, 'create').mockResolvedValueOnce(failure)

    expect(await recorder.record(formSubmissionId, form)).toBe(failure)
  })

  it('uses a dated, non-empty consent text version', () => {
    expect(MARKETING_CONSENT_TEXT_VERSION).toBe('2026-12-v1')
  })
})
