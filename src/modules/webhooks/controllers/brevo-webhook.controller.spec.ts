import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { err, ok } from '@common/utils/result'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import { HTTP_STATUS } from '@common/constants/http-status'

const { mockUpsertSuppression, mockLoggerWarn, mockLoggerError } = vi.hoisted(() => ({
  mockUpsertSuppression: vi.fn(),
  mockLoggerWarn: vi.fn(),
  mockLoggerError: vi.fn(),
}))

vi.mock('@infra/mail/repositories/prisma-email-suppression.repository', () => ({
  PrismaEmailSuppressionRepository: class {
    upsertSuppression = mockUpsertSuppression
  },
}))

vi.mock('@infra/logger', () => ({
  logger: {
    warn: mockLoggerWarn,
    error: mockLoggerError,
  },
}))

import { env } from '@config/env/index'
import { brevoWebhookBodySchema, brevoWebhookController, warnIfBrevoWebhookIsOff } from './brevo-webhook.controller'

const TEST_SECRET = 'brevo-unit-secret-çã-✓-32-bytes!'
const originalSecret = env.BREVO_WEBHOOK_SECRET

function createMockReply() {
  const send = vi.fn().mockImplementation((payload: unknown) => payload)
  const status = vi.fn().mockReturnValue({ send })
  return {
    reply: { status, send } as unknown as FastifyReply,
    status,
    send,
  }
}

function createMockRequest(body: Record<string, unknown>, headers: Record<string, string | string[] | undefined> = {}) {
  return {
    body,
    headers,
  } as unknown as FastifyRequest<{ Body: ReturnType<typeof brevoWebhookBodySchema.parse> }>
}

afterAll(() => {
  ;(env as { BREVO_WEBHOOK_SECRET?: string }).BREVO_WEBHOOK_SECRET = originalSecret
})

describe('when the API starts', () => {
  it.each([
    ['warns, naming the setting, without the secret', undefined, 1],
    ['says nothing with it', TEST_SECRET, 0],
  ])('%s', (_what, secret, warnings) => {
    mockLoggerWarn.mockClear()
    ;(env as { BREVO_WEBHOOK_SECRET?: string }).BREVO_WEBHOOK_SECRET = secret

    warnIfBrevoWebhookIsOff()

    expect(mockLoggerWarn).toHaveBeenCalledTimes(warnings)
    if (warnings) expect(mockLoggerWarn).toHaveBeenCalledWith(expect.stringContaining('BREVO_WEBHOOK_SECRET'))
  })
})

describe('brevoWebhookBodySchema', () => {
  it('trims event and email and accepts optional message-id and string/number id', () => {
    const parsedWithNumberId = brevoWebhookBodySchema.parse({
      event: '  hard_bounce  ',
      email: '  User@Example.com  ',
      'message-id': '<msg-1@brevo>',
      id: 42,
    })
    expect(parsedWithNumberId).toEqual({
      event: 'hard_bounce',
      email: 'User@Example.com',
      'message-id': '<msg-1@brevo>',
      id: 42,
    })

    const parsedWithStringId = brevoWebhookBodySchema.parse({
      event: 'spam',
      email: 'user@example.com',
      id: 'evt-99',
    })
    expect(parsedWithStringId).toEqual({
      event: 'spam',
      email: 'user@example.com',
      id: 'evt-99',
    })
  })

  it('rejects empty/blank event, invalid email, and invalid id types', () => {
    expect(brevoWebhookBodySchema.safeParse({}).success).toBe(false)
    expect(brevoWebhookBodySchema.safeParse({ event: '   ', email: 'user@example.com' }).success).toBe(false)
    expect(brevoWebhookBodySchema.safeParse({ event: 'spam', email: 'not-an-email' }).success).toBe(false)
    expect(brevoWebhookBodySchema.safeParse({ event: 'spam', email: 'user@example.com', id: true }).success).toBe(false)
    expect(
      brevoWebhookBodySchema.safeParse({ event: 'spam', email: 'user@example.com', 'message-id': 123 }).success,
    ).toBe(false)
  })
})

describe('brevoWebhookController', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(env as { BREVO_WEBHOOK_SECRET?: string }).BREVO_WEBHOOK_SECRET = TEST_SECRET
    mockUpsertSuppression.mockResolvedValue(ok(undefined))
  })

  describe('authentication via x-brevo-webhook-secret', () => {
    it.each([
      ['missing header', {}, TEST_SECRET],
      ['empty header', { 'x-brevo-webhook-secret': '' }, TEST_SECRET],
      ['array header', { 'x-brevo-webhook-secret': [TEST_SECRET] }, TEST_SECRET],
      ['different-length wrong secret', { 'x-brevo-webhook-secret': 'short' }, TEST_SECRET],
      [
        'same-length wrong secret',
        { 'x-brevo-webhook-secret': 'x'.repeat(Buffer.byteLength(TEST_SECRET, 'utf8')) },
        TEST_SECRET,
      ],
      ['missing expected secret in env', { 'x-brevo-webhook-secret': TEST_SECRET }, undefined],
      ['empty expected secret in env', { 'x-brevo-webhook-secret': TEST_SECRET }, ''],
      ['both header and env missing', {}, undefined],
    ])('returns 401 when %s', async (_label, headers, expectedSecret) => {
      ;(env as { BREVO_WEBHOOK_SECRET?: string }).BREVO_WEBHOOK_SECRET = expectedSecret
      const { reply, status, send } = createMockReply()
      const request = createMockRequest({ event: 'hard_bounce', email: 'bad@example.com' }, headers)

      const result = await brevoWebhookController(request, reply)

      expect(status).toHaveBeenCalledExactlyOnceWith(HTTP_STATUS.UNAUTHORIZED)
      expect(send).toHaveBeenCalledExactlyOnceWith({ ok: false, message: 'Unauthorized webhook request' })
      expect(result).toEqual({ ok: false, message: 'Unauthorized webhook request' })
      expect(mockUpsertSuppression).not.toHaveBeenCalled()
    })
  })

  describe('event filtering & normalization', () => {
    it('ignores non-suppression events with 200 { ok: true, suppressed: false }', async () => {
      const { reply, status, send } = createMockReply()
      const request = createMockRequest(
        { event: 'delivered', email: 'good@example.com' },
        { 'x-brevo-webhook-secret': TEST_SECRET },
      )

      const result = await brevoWebhookController(request, reply)

      expect(status).toHaveBeenCalledExactlyOnceWith(HTTP_STATUS.OK)
      expect(send).toHaveBeenCalledExactlyOnceWith({ ok: true, suppressed: false })
      expect(result).toEqual({ ok: true, suppressed: false })
      expect(mockUpsertSuppression).not.toHaveBeenCalled()
      expect(mockLoggerWarn).not.toHaveBeenCalled()
      expect(mockLoggerError).not.toHaveBeenCalled()
    })

    it('handles non-string event values safely as ignored', async () => {
      const { reply, status, send } = createMockReply()
      const request = createMockRequest(
        { event: 12345, email: 'good@example.com' },
        { 'x-brevo-webhook-secret': TEST_SECRET },
      )

      await brevoWebhookController(request, reply)

      expect(status).toHaveBeenCalledExactlyOnceWith(HTTP_STATUS.OK)
      expect(send).toHaveBeenCalledExactlyOnceWith({ ok: true, suppressed: false })
      expect(mockUpsertSuppression).not.toHaveBeenCalled()
    })

    it.each([
      ['hard_bounce', 'HARD_BOUNCE'],
      ['HARD_BOUNCE', 'HARD_BOUNCE'],
      ['spam', 'SPAM'],
      ['Spam', 'SPAM'],
      ['blocked', 'BLOCKED'],
      ['invalid_email', 'INVALID_EMAIL'],
    ])('maps event "%s" to suppression reason "%s"', async (eventName, expectedReason) => {
      const { reply, status, send } = createMockReply()
      const request = createMockRequest(
        { event: eventName, email: 'bounced@example.com', 'message-id': '<msg-1@brevo>' },
        { 'x-brevo-webhook-secret': TEST_SECRET },
      )

      const result = await brevoWebhookController(request, reply)

      expect(mockUpsertSuppression).toHaveBeenCalledExactlyOnceWith(
        'bounced@example.com',
        expectedReason,
        '<msg-1@brevo>',
      )
      expect(mockLoggerWarn).toHaveBeenCalledExactlyOnceWith(
        { reason: expectedReason, sourceEventId: '<msg-1@brevo>' },
        'Endereço adicionado à lista de supressão via webhook Brevo',
      )
      expect(mockLoggerError).not.toHaveBeenCalled()
      expect(status).toHaveBeenCalledExactlyOnceWith(HTTP_STATUS.OK)
      expect(send).toHaveBeenCalledExactlyOnceWith({ ok: true, suppressed: true })
      expect(result).toEqual({ ok: true, suppressed: true })
    })
  })

  describe('sourceEventId resolution', () => {
    it('prefers message-id over numeric id when both are provided', async () => {
      const { reply } = createMockReply()
      const request = createMockRequest(
        { event: 'spam', email: 'a@example.com', 'message-id': '<preferred>', id: 999 },
        { 'x-brevo-webhook-secret': TEST_SECRET },
      )

      await brevoWebhookController(request, reply)

      expect(mockUpsertSuppression).toHaveBeenCalledExactlyOnceWith('a@example.com', 'SPAM', '<preferred>')
    })

    it('falls back to String(id) when message-id is absent, including id=0', async () => {
      const { reply } = createMockReply()
      await brevoWebhookController(
        createMockRequest(
          { event: 'blocked', email: 'a@example.com', id: 12345 },
          { 'x-brevo-webhook-secret': TEST_SECRET },
        ),
        reply,
      )
      expect(mockUpsertSuppression).toHaveBeenCalledWith('a@example.com', 'BLOCKED', '12345')

      mockUpsertSuppression.mockClear()
      await brevoWebhookController(
        createMockRequest(
          { event: 'blocked', email: 'a@example.com', id: 0 },
          { 'x-brevo-webhook-secret': TEST_SECRET },
        ),
        reply,
      )
      expect(mockUpsertSuppression).toHaveBeenCalledWith('a@example.com', 'BLOCKED', '0')
    })

    it('passes undefined sourceEventId when neither message-id nor id is present', async () => {
      const { reply } = createMockReply()
      const request = createMockRequest(
        { event: 'invalid_email', email: 'a@example.com' },
        { 'x-brevo-webhook-secret': TEST_SECRET },
      )

      await brevoWebhookController(request, reply)

      expect(mockUpsertSuppression).toHaveBeenCalledExactlyOnceWith('a@example.com', 'INVALID_EMAIL', undefined)
      expect(mockLoggerWarn).toHaveBeenCalledExactlyOnceWith(
        { reason: 'INVALID_EMAIL', sourceEventId: undefined },
        'Endereço adicionado à lista de supressão via webhook Brevo',
      )
    })
  })

  describe('persistence errors', () => {
    it('logs the error and answers 429, the only status Brevo tries again, when upsertSuppression fails', async () => {
      const dbError = new DatabaseQueryError(new Error('db down'))
      mockUpsertSuppression.mockResolvedValueOnce(err(dbError))

      const { reply, status, send } = createMockReply()
      const request = createMockRequest(
        { event: 'hard_bounce', email: 'bounced@example.com', 'message-id': '<msg-err>' },
        { 'x-brevo-webhook-secret': TEST_SECRET },
      )

      const result = await brevoWebhookController(request, reply)

      expect(mockLoggerError).toHaveBeenCalledExactlyOnceWith(
        { err: dbError, reason: 'HARD_BOUNCE' },
        'Falha ao persistir supressão de e-mail recebida via webhook Brevo',
      )
      expect(mockLoggerWarn).not.toHaveBeenCalled()
      expect(status).toHaveBeenCalledExactlyOnceWith(HTTP_STATUS.TOO_MANY_REQUESTS)
      expect(send).toHaveBeenCalledExactlyOnceWith({ ok: false })
      expect(result).toEqual({ ok: false })
    })
  })
})
