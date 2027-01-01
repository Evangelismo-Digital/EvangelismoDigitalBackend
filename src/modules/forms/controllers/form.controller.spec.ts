import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { FastifyReply } from 'fastify'

const { mockExecute, enqueueOutboxDispatch, ringMarketingWorker, mapError, logInfo } = vi.hoisted(() => ({
  mockExecute: vi.fn(),
  enqueueOutboxDispatch: vi.fn(),
  ringMarketingWorker: vi.fn(),
  mapError: vi.fn(),
  logInfo: vi.fn(),
}))

vi.mock('@modules/forms/factories/make-form-submission.service', () => ({
  makeFormSubmissionUseCase: () => ({ execute: mockExecute }),
}))
vi.mock('@infra/outbox/queue/outbox-dispatch-queue', () => ({ enqueueOutboxDispatch }))
vi.mock('@modules/marketing/jobs/marketing-signup-queue', () => ({ ringMarketingWorker }))
vi.mock('@common/filters/http-error-mapper', () => ({ HttpErrorMapper: { map: mapError } }))
vi.mock('@infra/logger', () => ({ logger: { info: logInfo, warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { formSubmission } from './form.controller'
import { ok, err } from '@common/utils/result'
import { FormAlreadyExistsError } from '@modules/forms/errors/form-already-exists-error'

const BODY = { name: 'Maria', lastName: 'Silva', email: 'maria@example.com', decisaoPorCristo: false }
const SANITIZED = { name: 'Maria', lastName: 'Silva', email: 'maria@example.com', phone: null }
const OUTBOX_EVENT = { publicId: '01940000-0000-7000-8000-0000000000ee' }
const SIGNUP = { publicId: '01940000-0000-7000-8000-0000000000aa', nextAttemptAt: new Date() }
const CLIENT_IP = '203.0.113.7'

function fakeReply() {
  const send = vi.fn((payload: unknown) => ({ sent: payload }))
  const code = vi.fn(() => ({ send }))
  return { reply: { code } as unknown as FastifyReply, code, send }
}

function submit(reply: FastifyReply) {
  const request = { body: BODY, ip: CLIENT_IP } as unknown as Parameters<typeof formSubmission>[0]
  return formSubmission(request, reply)
}

function succeedWith(outboxEvents: unknown[], marketingSignup: unknown) {
  mockExecute.mockResolvedValue(
    ok({ kind: 'created', sanitizedFormSubmission: SANITIZED, outboxEvents, marketingSignup }),
  )
}

describe('formSubmission controller', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    enqueueOutboxDispatch.mockResolvedValue(undefined)
    ringMarketingWorker.mockResolvedValue(true)
  })

  it('hands the use case the body plus the client address from request.ip', async () => {
    succeedWith([], null)

    await submit(fakeReply().reply)

    expect(mockExecute).toHaveBeenCalledExactlyOnceWith({ ...BODY, ipAddress: CLIENT_IP })
  })

  it('answers 201 with only the sanitized submission: no outbox event, no signup id', async () => {
    succeedWith([OUTBOX_EVENT], SIGNUP)
    const { reply, code, send } = fakeReply()

    const answer = await submit(reply)

    expect(code).toHaveBeenCalledExactlyOnceWith(201)
    expect(send).toHaveBeenCalledExactlyOnceWith({ sanitizedFormSubmission: SANITIZED })
    expect(answer).toEqual({ sent: { sanitizedFormSubmission: SANITIZED } })
    expect(mapError).not.toHaveBeenCalled()
  })

  it('logs which events were created, and nothing the person wrote', async () => {
    succeedWith([OUTBOX_EVENT], null)

    await submit(fakeReply().reply)

    expect(logInfo).toHaveBeenCalledExactlyOnceWith(
      { outboxEventIds: [OUTBOX_EVENT.publicId] },
      'Formulário recebido com sucesso',
    )
  })

  it('delegates a failed result to HttpErrorMapper and hands nothing off', async () => {
    const failure = new Error('form rejected')
    mockExecute.mockResolvedValue(err(failure))
    mapError.mockReturnValue('mapped-reply')
    const { reply, code } = fakeReply()

    const answer = await submit(reply)

    expect(mapError).toHaveBeenCalledExactlyOnceWith(failure, reply)
    expect(answer).toBe('mapped-reply')
    expect(code).not.toHaveBeenCalled()
    expect(enqueueOutboxDispatch).not.toHaveBeenCalled()
    expect(ringMarketingWorker).not.toHaveBeenCalled()
  })

  it('enqueues every event the use case produced, and nothing without one', async () => {
    const other = { publicId: '01940000-0000-7000-8000-0000000000ff' }
    succeedWith([OUTBOX_EVENT, other], null)
    await submit(fakeReply().reply)
    expect(enqueueOutboxDispatch.mock.calls).toEqual([[OUTBOX_EVENT], [other]])

    enqueueOutboxDispatch.mockClear()
    succeedWith([], null)
    await submit(fakeReply().reply)
    expect(enqueueOutboxDispatch).not.toHaveBeenCalled()
  })

  it('enqueues the marketing signup only when a consent was recorded', async () => {
    succeedWith([], SIGNUP)
    await submit(fakeReply().reply)
    expect(ringMarketingWorker).toHaveBeenCalledExactlyOnceWith(SIGNUP)

    ringMarketingWorker.mockClear()
    succeedWith([OUTBOX_EVENT], null)
    await submit(fakeReply().reply)
    expect(ringMarketingWorker).not.toHaveBeenCalled()
  })

  it.each([
    ['rings the worker for the opt-in it saved', SIGNUP, 1],
    ['rings nobody without a new opt-in', null, 0],
  ])('answers a returning address with the usual 409, and %s', async (_label, marketingSignup, rings) => {
    mockExecute.mockResolvedValue(ok({ kind: 'already_submitted', marketingSignup }))
    mapError.mockReturnValue('conflict-reply')
    const { reply, code } = fakeReply()

    expect(await submit(reply)).toBe('conflict-reply')

    expect(mapError).toHaveBeenCalledExactlyOnceWith(new FormAlreadyExistsError(), reply)
    expect(ringMarketingWorker.mock.calls).toEqual(rings ? [[SIGNUP]] : [])
    expect(code).not.toHaveBeenCalled()
    expect(logInfo).not.toHaveBeenCalled()
  })

  it('answers without awaiting either hand-off: a stalled queue never holds the response', async () => {
    enqueueOutboxDispatch.mockReturnValue(new Promise(() => {}))
    ringMarketingWorker.mockReturnValue(new Promise(() => {}))
    succeedWith([OUTBOX_EVENT], SIGNUP)
    const { reply, code } = fakeReply()

    await expect(submit(reply)).resolves.toEqual({ sent: { sanitizedFormSubmission: SANITIZED } })
    expect(code).toHaveBeenCalledWith(201)
  })
})
