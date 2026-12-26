import { EventEmitter } from 'node:events'
import type { Worker } from 'bullmq'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { logger } from '@infra/logger'
import { captureError } from '@infra/sentry/capture'
import { logWorkerErrors } from './log-worker-errors'

vi.mock('@infra/logger', () => ({ logger: { error: vi.fn() } }))
vi.mock('@infra/sentry/capture', () => ({ captureError: vi.fn() }))

describe('logWorkerErrors', () => {
  const worker = new EventEmitter()
  logWorkerErrors(worker as unknown as Worker, 'MailWorker')

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('sends an unexpected error of the worker to the logs and to Sentry, with its name', () => {
    const err = new Error('could not renew lock for job 7')

    worker.emit('error', err)

    expect(logger.error).toHaveBeenCalledExactlyOnceWith({ err, worker: 'MailWorker' }, 'Erro interno do worker')
    expect(captureError).toHaveBeenCalledExactlyOnceWith(err, { worker: 'MailWorker' })
  })

  it('stays quiet about a Redis outage, which the connection already reports', () => {
    worker.emit('error', Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }))

    expect(logger.error).not.toHaveBeenCalled()
    expect(captureError).not.toHaveBeenCalled()
  })
})
