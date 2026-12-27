import { describe, expect, it } from 'vitest'
import { FailureMode } from '@common/types/failure-mode/failure-mode.enum'
import { ConstantContactError } from './constant-contact-error'

describe('ConstantContactError', () => {
  it.each([
    'provider_unavailable',
    'timeout',
    'network_error',
    'throttled',
    'refresh_in_progress',
    'token_store_unavailable',
    'rate_limited_locally',
    'gate_unavailable',
    'shutting_down',
    'quota_exceeded',
  ] as const)('%s is RETRYABLE', (reason) => {
    expect(new ConstantContactError(reason).failureMode).toBe(FailureMode.RETRYABLE)
  })

  it.each([
    'validation_rejected',
    'target_forbidden',
    'target_not_found',
    'unexpected_response',
    'invalid_token_response',
    'invalid_grant',
    'invalid_client',
    'missing_refresh_token',
    'token_request_rejected',
    'token_store_unreadable',
    'unauthorized',
  ] as const)('%s is PERMANENT', (reason) => {
    expect(new ConstantContactError(reason).failureMode).toBe(FailureMode.PERMANENT)
  })

  it.each([
    'invalid_grant',
    'invalid_client',
    'missing_refresh_token',
    'token_request_rejected',
    'token_store_unreadable',
    'unauthorized',
  ] as const)('%s pauses the whole integration', (reason) => {
    expect(new ConstantContactError(reason).pausesIntegration).toBe(true)
  })

  it.each(['validation_rejected', 'timeout', 'quota_exceeded', 'target_not_found'] as const)(
    '%s does not pause the integration',
    (reason) => {
      expect(new ConstantContactError(reason).pausesIntegration).toBe(false)
    },
  )

  it('carries only safe metadata and never a cause', () => {
    const error = new ConstantContactError('validation_rejected', {
      httpStatus: 400,
      errorKeys: ['contacts.api.validation.error'],
      retryAfterMs: 1_000,
    })

    expect(error).toMatchObject({
      reason: 'validation_rejected',
      httpStatus: 400,
      errorKeys: ['contacts.api.validation.error'],
      retryAfterMs: 1_000,
    })
    expect(error.cause).toBeUndefined()
    expect(error.originalError).toBeUndefined()
    expect(error.body.code).toBe('CONSTANT_CONTACT_VALIDATION_REJECTED')
  })

  it('names itself and says only the reason code in its message', () => {
    const error = new ConstantContactError('quota_exceeded')

    expect(error.name).toBe('ConstantContactError')
    expect(error.body).toMatchObject({
      code: 'CONSTANT_CONTACT_QUOTA_EXCEEDED',
      message: 'Constant Contact: quota_exceeded',
    })
  })
})
