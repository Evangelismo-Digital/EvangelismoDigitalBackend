import request from 'supertest'
import { expect, vi, type TestContext } from 'vitest'
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber'
import { ok } from '@common/utils/result.js'
import { FormsSubmissionUseCase } from '@modules/forms/services/forms-submission.service.js'
import { InMemoryFormsSubmissionRepository } from '@modules/forms/repositories/in-memory-forms-submission.repository.js'

// The real use case over an in-memory store: what matters here is what ends up stored.
const { makeFormSubmissionUseCase } = vi.hoisted(() => ({ makeFormSubmissionUseCase: vi.fn() }))

vi.mock('@modules/forms/factories/make-form-submission.service', () => ({ makeFormSubmissionUseCase }))
vi.mock('@infra/outbox/queue/outbox-dispatch-queue', () => ({ enqueueOutboxDispatch: vi.fn() }))

const { app } = await import('app')

const feature = await loadFeature('features/form-submission-religious-data-consent.feature')

const DECISION = { name: 'Maria', lastName: 'Silva', email: 'maria@example.com', decisaoPorCristo: true }

describeFeature(feature, ({ Scenario, BeforeAllScenarios, AfterAllScenarios, BeforeEachScenario }) => {
  let response: request.Response
  let forms: InMemoryFormsSubmissionRepository

  BeforeAllScenarios(async () => {
    await app.ready()
  })

  AfterAllScenarios(async () => {
    await app.close()
  })

  BeforeEachScenario(() => {
    forms = new InMemoryFormsSubmissionRepository()
    const register = vi.fn().mockResolvedValue(ok({ publicId: 'evt' }))
    makeFormSubmissionUseCase.mockReturnValue(new FormsSubmissionUseCase(forms, { register }))
  })

  function givenApi(Given: (text: string, fn: () => void) => void) {
    Given('the API is running', () => {
      expect(app.server).toBeDefined()
    })
  }

  function thenStatus(Then: (text: string, fn: (ctx: TestContext, status: number) => void) => void) {
    Then('the response status is {number}', (_ctx: TestContext, status: number) => {
      expect(response.status).toBe(status)
    })
  }

  Scenario('A decision with consent is kept, with the proof', ({ Given, When, Then, And }) => {
    givenApi(Given)
    When('the client sends a decision for Jesus with religiousDataConsent true', async () => {
      response = await request(app.server)
        .post('/forms/submit-form')
        .send({ ...DECISION, religiousDataConsent: true })
    })
    thenStatus(Then)
    And('the decision is stored with the date and the text version of the consent', () => {
      expect(forms.items).toMatchObject([
        {
          decisaoPorCristo: true,
          religiousDataConsent: true,
          religiousDataConsentAt: expect.any(Date),
          religiousDataConsentTextVersion: '2026-12-v1',
        },
      ])
    })
  })

  Scenario('A decision without consent is dropped, and the contact still arrives', ({ Given, When, Then, And }) => {
    givenApi(Given)
    When('the client sends a decision for Jesus without religiousDataConsent', async () => {
      response = await request(app.server).post('/forms/submit-form').send(DECISION)
    })
    thenStatus(Then)
    And('the contact is stored without the decision and without a consent', () => {
      expect(forms.items).toMatchObject([
        {
          email: DECISION.email,
          decisaoPorCristo: false,
          religiousDataConsent: false,
          religiousDataConsentAt: null,
          religiousDataConsentTextVersion: null,
        },
      ])
    })
  })
})
