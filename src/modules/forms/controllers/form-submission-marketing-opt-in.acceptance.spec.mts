import request from 'supertest'
import { expect, vi, type TestContext } from 'vitest'
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber'

// The use case is replaced at its factory: these scenarios pin the HTTP
// contract around the opt-in (status, body shape, hand-off after commit), not
// the consent rules — those are the eligibility and use-case suites' job.
const { mockExecute, enqueueOutboxDispatch, ringMarketingWorker } = vi.hoisted(() => ({
  mockExecute: vi.fn(),
  enqueueOutboxDispatch: vi.fn(),
  ringMarketingWorker: vi.fn(),
}))

vi.mock('@modules/forms/factories/make-form-submission.service', () => ({
  makeFormSubmissionUseCase: () => ({ execute: mockExecute }),
}))
vi.mock('@infra/outbox/queue/outbox-dispatch-queue', () => ({ enqueueOutboxDispatch }))
vi.mock('@modules/marketing/jobs/marketing-signup-queue', () => ({ ringMarketingWorker }))

const { app } = await import('app')

const feature = await loadFeature('features/form-submission-marketing-opt-in.feature')

const FORM = { name: 'Maria', lastName: 'Silva', email: 'maria@example.com', decisaoPorCristo: false }
const SIGNUP = { publicId: '01940000-0000-7000-8000-0000000000aa', nextAttemptAt: new Date() }

describeFeature(feature, ({ Scenario, BeforeAllScenarios, AfterAllScenarios, BeforeEachScenario }) => {
  let response: request.Response
  let outboxEvents: { publicId: string }[]

  BeforeAllScenarios(async () => {
    await app.ready()
  })

  AfterAllScenarios(async () => {
    await app.close()
  })

  BeforeEachScenario(() => {
    mockExecute.mockReset()
    enqueueOutboxDispatch.mockReset()
    ringMarketingWorker.mockReset()
    ringMarketingWorker.mockResolvedValue(true)
    outboxEvents = [{ publicId: 'visitor' }, { publicId: 'staff' }]
    // The fake use case mirrors the real rule only as far as the controller needs:
    // a signup exists exactly for the boolean `true`.
    mockExecute.mockImplementation(async (input: Record<string, unknown>) => ({
      success: true,
      value: {
        kind: 'created',
        sanitizedFormSubmission: { name: input.name, lastName: input.lastName, email: input.email, phone: null },
        outboxEvents,
        marketingSignup: input.marketingOptIn === true ? SIGNUP : null,
      },
    }))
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

  function submitOptedIn(When: (text: string, fn: () => Promise<void>) => void) {
    When('the client submits the form with marketingOptIn true', async () => {
      response = await request(app.server)
        .post('/forms/submit-form')
        .send({ ...FORM, marketingOptIn: true })
    })
  }

  Scenario(
    'An explicit opt-in is accepted and handed to the marketing queue after the response',
    ({ Given, When, Then, And }) => {
      givenApi(Given)
      submitOptedIn(When)
      thenStatus(Then)

      And('the response body has the same shape as a form without the opt-in', () => {
        expect(Object.keys(response.body)).toEqual(['sanitizedFormSubmission'])
        expect(response.body.sanitizedFormSubmission).not.toHaveProperty('marketingOptIn')
        expect(JSON.stringify(response.body)).not.toContain(SIGNUP.publicId)
      })

      And('the consent is handed to the marketing queue', () => {
        expect(ringMarketingWorker).toHaveBeenCalledExactlyOnceWith(SIGNUP)
      })
    },
  )

  Scenario(
    'A malformed opt-in never fails the form and is passed on untouched for the server to reject',
    ({ Given, When, Then, And }) => {
      givenApi(Given)

      When('the client submits the form with marketingOptIn {string}', async (_ctx: TestContext, value: string) => {
        response = await request(app.server)
          .post('/forms/submit-form')
          .send({ ...FORM, marketingOptIn: value })
      })

      thenStatus(Then)

      And('the use case received marketingOptIn {string} as a string', (_ctx: TestContext, value: string) => {
        expect(mockExecute.mock.calls[0][0].marketingOptIn).toBe(value)
      })

      And('nothing is handed to the marketing queue', () => {
        expect(ringMarketingWorker).not.toHaveBeenCalled()
      })
    },
  )

  Scenario('A returning visitor who opts in gets the usual conflict, and their opt-in is delivered', (steps) => {
    const { Given, And, When, Then } = steps
    givenApi(Given)

    And('the visitor already sent the form once', () => {
      mockExecute.mockResolvedValue({ success: true, value: { kind: 'already_submitted', marketingSignup: SIGNUP } })
    })

    submitOptedIn(When)
    thenStatus(Then)

    And('the response body is the usual conflict', () => {
      expect(response.body).toMatchObject({ code: 'FORM_ALREADY_EXISTS' })
      expect(JSON.stringify(response.body)).not.toContain(SIGNUP.publicId)
    })

    And('the consent is handed to the marketing queue', () => {
      expect(ringMarketingWorker).toHaveBeenCalledExactlyOnceWith(SIGNUP)
    })
  })

  Scenario('The response does not wait for a stalled marketing hand-off', ({ Given, And, When, Then }) => {
    givenApi(Given)

    And('the marketing queue never answers', () => {
      ringMarketingWorker.mockReturnValue(new Promise(() => {}))
    })

    submitOptedIn(When)
    thenStatus(Then)
  })

  Scenario("The form's own e-mails are not queued when they are muted", ({ Given, And, When, Then }) => {
    givenApi(Given)

    And('the form e-mails are muted', () => {
      outboxEvents = []
    })

    When('the client submits the form without an opt-in', async () => {
      response = await request(app.server).post('/forms/submit-form').send(FORM)
    })

    thenStatus(Then)

    And('no form e-mail is queued', () => {
      expect(enqueueOutboxDispatch).not.toHaveBeenCalled()
    })
  })
})
