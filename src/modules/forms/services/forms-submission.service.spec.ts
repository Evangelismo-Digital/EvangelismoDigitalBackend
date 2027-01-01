import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { CreatedForm, FormsSubmissionUseCase } from './forms-submission.service'
import { InMemoryFormsSubmissionRepository } from '@modules/forms/repositories/in-memory-forms-submission.repository'
import { FormSubmissionError } from '@modules/forms/errors/form-submission-error'
import { ok, err } from '@common/utils/result'
import { InMemoryMarketingConsentRepository } from '@modules/marketing/repositories/in-memory-marketing-consent.repository'
import { MarketingConsentRecorder } from '@modules/marketing/services/marketing-consent-recorder.service'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'

describe('Forms Submission Use Case', async () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  const mockEventRegistration = {
    register: vi.fn().mockResolvedValue(
      ok({
        id: 1,
        publicId: 'outbox-uuid',
        eventType: 'form_submission',
        payload: JSON.stringify({}),
        status: 'PENDING',
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    ),
  }

  function created(result: Awaited<ReturnType<FormsSubmissionUseCase['execute']>>): CreatedForm {
    if (!result.success || result.value.kind !== 'created') throw new Error('expected a created form')
    return result.value
  }

  it('should create a form submission successfully', async () => {
    const formsRepository = new InMemoryFormsSubmissionRepository()
    const formsSubmissionUseCase = new FormsSubmissionUseCase(formsRepository, mockEventRegistration)

    const data = {
      name: 'John Doe',
      lastName: 'Smith',
      email: 'test@example.com',
      decisaoPorCristo: true,
      religiousDataConsent: true,
      location: 'New York',
    }

    const result = await formsSubmissionUseCase.execute(data)
    expect(created(result).sanitizedFormSubmission).toMatchObject({
      name: data.name,
      lastName: data.lastName,
      email: data.email,
      decisaoPorCristo: data.decisaoPorCristo,
      location: data.location,
    })
  })

  it('should set location to null if not provided', async () => {
    const formsRepository = new InMemoryFormsSubmissionRepository()
    const useCase = new FormsSubmissionUseCase(formsRepository, mockEventRegistration)

    const data = {
      name: 'John',
      lastName: 'Smith',
      email: 'john@example.com',
      decisaoPorCristo: false,
    }

    const result = await useCase.execute(data)
    expect(created(result).sanitizedFormSubmission.location).toBeNull()
  })

  it('persists the phone and carries it in the outbox payload', async () => {
    const formsRepository = new InMemoryFormsSubmissionRepository()
    const useCase = new FormsSubmissionUseCase(formsRepository, mockEventRegistration)

    const result = await useCase.execute({
      name: 'John',
      lastName: 'Smith',
      email: 'john@example.com',
      phone: '21987654321',
      decisaoPorCristo: false,
    })

    expect(created(result).sanitizedFormSubmission.phone).toBe('21987654321')
    expect(formsRepository.items[0].phone).toBe('21987654321')
    expect(mockEventRegistration.register).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ phone: '21987654321' }) }),
    )
  })

  it('stores and forwards a missing phone as null', async () => {
    const formsRepository = new InMemoryFormsSubmissionRepository()
    const useCase = new FormsSubmissionUseCase(formsRepository, mockEventRegistration)

    const result = await useCase.execute({
      name: 'John',
      lastName: 'Smith',
      email: 'john@example.com',
      decisaoPorCristo: false,
    })

    expect(created(result).sanitizedFormSubmission.phone).toBeNull()
    expect(formsRepository.items[0].phone).toBeNull()
    expect(mockEventRegistration.register).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ phone: null }) }),
    )
  })

  it('should set ipAddress to null if not provided', async () => {
    const formsRepository = new InMemoryFormsSubmissionRepository()
    const useCase = new FormsSubmissionUseCase(formsRepository, mockEventRegistration)

    const data = {
      name: 'John',
      lastName: 'Smith',
      email: 'john@example.com',
      decisaoPorCristo: false,
    }

    const result = await useCase.execute(data)
    expect(created(result).sanitizedFormSubmission.ipAddress).toBeNull()
  })

  it('should map ipAddress properly if provided', async () => {
    const formsRepository = new InMemoryFormsSubmissionRepository()
    const useCase = new FormsSubmissionUseCase(formsRepository, mockEventRegistration)

    const data = {
      name: 'John',
      lastName: 'Smith',
      email: 'john@example.com',
      decisaoPorCristo: false,
      ipAddress: '192.168.1.1',
    }

    const result = await useCase.execute(data)
    expect(created(result).sanitizedFormSubmission.ipAddress).toBe('192.168.1.1')
  })

  it('should return FormSubmissionError if repository returns null/failure', async () => {
    const formsRepository = new InMemoryFormsSubmissionRepository()
    vi.spyOn(formsRepository, 'create').mockResolvedValueOnce(err(new FormSubmissionError()))
    const useCase = new FormsSubmissionUseCase(formsRepository, mockEventRegistration)

    const result = await useCase.execute({
      name: 'Test',
      lastName: 'User',
      email: 'test@example.com',
      decisaoPorCristo: true,
    })

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error).toBeInstanceOf(FormSubmissionError)
    }
  })

  it('reports a returning address as already submitted, creating and notifying nothing', async () => {
    const formsRepository = new InMemoryFormsSubmissionRepository()
    await formsRepository.create({
      name: 'Existing',
      lastName: 'User',
      email: 'existing@example.com',
      decisaoPorCristo: false,
      religiousDataConsent: false,
      marketingOptIn: false,
    })
    const useCase = new FormsSubmissionUseCase(formsRepository, mockEventRegistration)

    const result = await useCase.execute({
      name: 'New',
      lastName: 'User',
      email: 'existing@example.com',
      decisaoPorCristo: true,
    })

    // A success on purpose: a failure would roll the transaction back, opt-in included.
    expect(result).toEqual(ok({ kind: 'already_submitted', marketingSignup: null }))
    expect(formsRepository.items).toHaveLength(1)
    expect(formsRepository.items[0]).toMatchObject({ name: 'Existing', decisaoPorCristo: false })
    expect(mockEventRegistration.register).not.toHaveBeenCalled()
  })

  describe('religious information (the decision for Jesus) needs the 18+ consent', () => {
    const decision = { name: 'Maria', lastName: 'Souza', email: 'maria@example.com', decisaoPorCristo: true }

    async function submit(request: Parameters<FormsSubmissionUseCase['execute']>[0]) {
      const formsRepository = new InMemoryFormsSubmissionRepository()
      const useCase = new FormsSubmissionUseCase(formsRepository, mockEventRegistration)
      const result = created(await useCase.execute(request))
      const event = mockEventRegistration.register.mock.calls[0][0]
      return { stored: formsRepository.items[0], answered: result.sanitizedFormSubmission, emailed: event.payload }
    }

    it('keeps the decision, everywhere it goes, when the box was ticked', async () => {
      const { stored, answered, emailed } = await submit({ ...decision, religiousDataConsent: true })

      expect(stored).toMatchObject({ decisaoPorCristo: true, religiousDataConsent: true })
      expect(answered.decisaoPorCristo).toBe(true)
      expect(emailed.decisaoPorCristo).toBe(true)
    })

    it.each([
      ['absent', undefined],
      ['false', false],
      ['the string "true"', 'true'],
      ['1', 1],
    ])('drops the decision, and keeps the contact, when the consent is %s', async (_label, religiousDataConsent) => {
      const { stored, answered, emailed } = await submit({ ...decision, religiousDataConsent })

      expect(stored).toMatchObject({ email: decision.email, decisaoPorCristo: false, religiousDataConsent: false })
      expect(answered.decisaoPorCristo).toBe(false)
      expect(emailed.decisaoPorCristo).toBe(false)
    })

    it('records no consent when there is no religious information to consent to', async () => {
      const { stored } = await submit({ ...decision, decisaoPorCristo: false, religiousDataConsent: true })

      expect(stored).toMatchObject({ decisaoPorCristo: false, religiousDataConsent: false })
    })
  })

  describe('failures inside the transaction propagate unchanged', () => {
    const form = { name: 'Maria', lastName: 'Souza', email: 'maria@example.com', decisaoPorCristo: false }

    function failingRecorder(failure: DatabaseQueryError) {
      return { record: vi.fn().mockResolvedValue(err(failure)) } as unknown as MarketingConsentRecorder
    }

    it('returns a lookup failure other than "not found" instead of treating the address as new', async () => {
      const formsRepository = new InMemoryFormsSubmissionRepository()
      const failure = new DatabaseQueryError()
      vi.spyOn(formsRepository, 'findByEmail').mockResolvedValueOnce(err(failure))
      const useCase = new FormsSubmissionUseCase(formsRepository, mockEventRegistration)

      const result = await useCase.execute(form)

      expect(result).toEqual(err(failure))
      expect(formsRepository.items).toHaveLength(0)
    })

    it('returns a consent-store failure and registers no notification, so the transaction rolls back', async () => {
      const failure = new DatabaseQueryError()
      const useCase = new FormsSubmissionUseCase(new InMemoryFormsSubmissionRepository(), mockEventRegistration, {
        notificationEmailsEnabled: true,
        consentRecorder: failingRecorder(failure),
      })

      const result = await useCase.execute({ ...form, marketingOptIn: true })

      expect(result).toEqual(err(failure))
      expect(mockEventRegistration.register).not.toHaveBeenCalled()
    })

    it('returns an outbox registration failure', async () => {
      const failure = new DatabaseQueryError()
      const register = vi.fn().mockResolvedValue(err(failure))
      const useCase = new FormsSubmissionUseCase(new InMemoryFormsSubmissionRepository(), { register })

      const result = await useCase.execute(form)

      expect(result).toEqual(err(failure))
      expect(register).toHaveBeenCalledTimes(1)
    })

    it('returns the failure of the second e-mail too, so the transaction undoes the first', async () => {
      const failure = new DatabaseQueryError()
      const register = vi.fn().mockResolvedValueOnce(ok({})).mockResolvedValueOnce(err(failure))
      const useCase = new FormsSubmissionUseCase(new InMemoryFormsSubmissionRepository(), { register })

      expect(await useCase.execute(form)).toEqual(err(failure))
      expect(register).toHaveBeenCalledTimes(2)
    })
  })

  describe('notification e-mails and marketing consent', () => {
    const LIST = '0b5f8a52-1d0e-4c55-9a3e-2f6b7d1c9e40'
    const T0 = new Date('2026-12-26T12:00:00Z')
    const form = { name: 'Maria', lastName: 'Souza', email: 'maria@example.com', decisaoPorCristo: false }
    const NOT_AN_OPT_IN: [string, unknown][] = [
      ['absent', undefined],
      ['false', false],
      ['the string "true"', 'true'],
      ['1', 1],
    ]

    function setup(notificationEmailsEnabled = false) {
      const formsRepository = new InMemoryFormsSubmissionRepository()
      const consents = new InMemoryMarketingConsentRepository()
      const useCase = new FormsSubmissionUseCase(formsRepository, mockEventRegistration, {
        notificationEmailsEnabled,
        consentRecorder: new MarketingConsentRecorder(consents, LIST),
      })
      return { formsRepository, consents, useCase }
    }

    beforeEach(() => {
      vi.useFakeTimers({ now: T0, toFake: ['Date'] })
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it('does not queue the form e-mails when they are muted, but still stores the form', async () => {
      const { formsRepository, useCase } = setup()

      const result = await useCase.execute(form)

      expect(result).toMatchObject({ value: { kind: 'created', outboxEvents: [] } })
      expect(mockEventRegistration.register).not.toHaveBeenCalled()
      expect(formsRepository.items).toHaveLength(1)
    })

    it('registers one e-mail for the visitor and one for the staff when they are enabled', async () => {
      const { useCase } = setup(true)

      const result = await useCase.execute(form)

      expect(result).toMatchObject({
        value: { kind: 'created', outboxEvents: [{ publicId: 'outbox-uuid' }, { publicId: 'outbox-uuid' }] },
      })
      expect(mockEventRegistration.register.mock.calls).toEqual([
        [
          {
            type: 'FormVisitorEmailRequested',
            payload: { name: 'Maria', email: 'maria@example.com', decisaoPorCristo: false },
          },
        ],
        [{ type: 'FormStaffEmailRequested', payload: { ...form, phone: null, location: null } }],
      ])
    })

    it('saves the opt-in on the form, and a signup to deliver', async () => {
      const { formsRepository, consents, useCase } = setup()

      const result = await useCase.execute({ ...form, marketingOptIn: true })

      expect(formsRepository.items[0]).toMatchObject({ marketingOptIn: true, marketingOptInAt: T0 })
      expect(consents.items).toHaveLength(1)
      expect(consents.items[0]).toMatchObject({
        formSubmissionId: 1,
        email: form.email,
        firstName: 'Maria',
        lastName: 'Souza',
        listId: LIST,
        status: 'PENDING',
      })
      const { publicId, nextAttemptAt } = consents.items[0]
      expect(result).toMatchObject({ value: { kind: 'created', marketingSignup: { publicId, nextAttemptAt } } })
    })

    it.each(NOT_AN_OPT_IN)('saves no opt-in and no signup when the box is %s', async (_label, marketingOptIn) => {
      const { formsRepository, consents, useCase } = setup()

      const result = await useCase.execute({ ...form, marketingOptIn })

      expect(formsRepository.items[0]).toMatchObject({ marketingOptIn: false, marketingOptInAt: null })
      expect(consents.items).toHaveLength(0)
      expect(result).toMatchObject({ value: { marketingSignup: null } })
    })

    describe('someone who already sent the form', () => {
      it('has a new opt-in saved on that form and delivered', async () => {
        const { formsRepository, consents, useCase } = setup()
        await useCase.execute(form)

        const result = await useCase.execute({ ...form, name: 'Mariana', phone: '21987654321', marketingOptIn: true })

        expect(formsRepository.items).toHaveLength(1)
        // Only the consent columns change; the first form stays as it was sent.
        expect(formsRepository.items[0]).toMatchObject({
          name: 'Maria',
          phone: null,
          marketingOptIn: true,
          marketingOptInAt: T0,
        })
        expect(consents.items).toHaveLength(1)
        expect(consents.items[0]).toMatchObject({ formSubmissionId: 1, firstName: 'Mariana', status: 'PENDING' })
        const { publicId, nextAttemptAt } = consents.items[0]
        expect(result).toEqual(ok({ kind: 'already_submitted', marketingSignup: { publicId, nextAttemptAt } }))
      })

      it.each(NOT_AN_OPT_IN)('keeps their earlier opt-in when the box is now %s', async (_label, marketingOptIn) => {
        const { formsRepository, consents, useCase } = setup()
        await useCase.execute({ ...form, marketingOptIn: true })
        vi.setSystemTime(new Date('2026-12-27T12:00:00Z'))

        const result = await useCase.execute({ ...form, marketingOptIn })

        expect(result).toEqual(ok({ kind: 'already_submitted', marketingSignup: null }))
        expect(formsRepository.items[0]).toMatchObject({ marketingOptIn: true, marketingOptInAt: T0 })
        expect(consents.items).toHaveLength(1)
      })

      it('has the date renewed when they opt in again', async () => {
        const { formsRepository, useCase } = setup()
        await useCase.execute({ ...form, marketingOptIn: true })
        const later = new Date('2026-12-27T12:00:00Z')
        vi.setSystemTime(later)

        await useCase.execute({ ...form, marketingOptIn: true })

        expect(formsRepository.items[0].marketingOptInAt).toEqual(later)
      })

      it('gets the database failure back, so nothing is half saved', async () => {
        const { formsRepository, consents, useCase } = setup()
        await useCase.execute(form)
        const failure = new DatabaseQueryError()
        vi.spyOn(formsRepository, 'recordMarketingOptIn').mockResolvedValueOnce(err(failure))

        expect(await useCase.execute({ ...form, marketingOptIn: true })).toEqual(err(failure))
        expect(consents.items).toHaveLength(0)
      })
    })

    it('keeps the opt-in out of the sanitized submission the route returns', async () => {
      const { useCase } = setup()

      const result = await useCase.execute({ ...form, marketingOptIn: true })

      if (!result.success || result.value.kind !== 'created') throw new Error('expected a created form')
      expect(Object.keys(result.value.sanitizedFormSubmission).sort()).toEqual([
        'decisaoPorCristo',
        'email',
        'ipAddress',
        'lastName',
        'location',
        'name',
        'phone',
      ])
    })
  })
})
