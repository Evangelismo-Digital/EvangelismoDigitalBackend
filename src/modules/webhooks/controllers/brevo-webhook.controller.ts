import { timingSafeEqual } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { env } from '@config/env/index'
import { HTTP_STATUS } from '@common/constants/http-status'
import { isErr } from '@common/utils/result'
import { logger } from '@infra/logger'
import { PrismaEmailSuppressionRepository } from '@infra/mail/repositories/prisma-email-suppression.repository'
import type { SuppressionReason } from '@infra/mail/repositories/email-suppression-repository.interface'

export const brevoWebhookBodySchema = z.object({
  event: z.string().trim().min(1),
  email: z.string().trim().pipe(z.email()),
  'message-id': z.string().optional(),
  id: z.union([z.string(), z.number()]).optional(),
})

type BrevoWebhookBody = z.infer<typeof brevoWebhookBodySchema>

const EVENT_TO_REASON: ReadonlyMap<string, SuppressionReason> = new Map([
  ['hard_bounce', 'HARD_BOUNCE'],
  ['spam', 'SPAM'],
  ['blocked', 'BLOCKED'],
  ['invalid_email', 'INVALID_EMAIL'],
])

function secretsMatch(provided: string | undefined, expected: string | undefined): boolean {
  if (!provided || !expected) return false
  const a = Buffer.from(provided, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

function resolveSourceEventId(body: BrevoWebhookBody): string | undefined {
  if (body['message-id']) return body['message-id']
  return body.id !== undefined ? String(body.id) : undefined
}

function normalizeWebhookEvent(value: unknown): string {
  return typeof value === 'string' ? value.toLowerCase() : ''
}

/** Without the secret every notice is refused, and Brevo does not send a refused one again. */
export function warnIfBrevoWebhookIsOff(): void {
  if (env.BREVO_WEBHOOK_SECRET) return
  logger.warn(
    'BREVO_WEBHOOK_SECRET ausente: os avisos da Brevo (endereço inválido, spam) serão recusados e a lista de supressão não será atualizada.',
  )
}

export async function brevoWebhookController(request: FastifyRequest<{ Body: BrevoWebhookBody }>, reply: FastifyReply) {
  const headerVal = request.headers['x-brevo-webhook-secret']
  const provided = typeof headerVal === 'string' ? headerVal : undefined

  if (!secretsMatch(provided, env.BREVO_WEBHOOK_SECRET)) {
    return reply.status(HTTP_STATUS.UNAUTHORIZED).send({ ok: false, message: 'Unauthorized webhook request' })
  }

  const reason = EVENT_TO_REASON.get(normalizeWebhookEvent(request.body.event))
  if (!reason) {
    return reply.status(HTTP_STATUS.OK).send({ ok: true, suppressed: false })
  }

  const sourceEventId = resolveSourceEventId(request.body)
  const repo = new PrismaEmailSuppressionRepository()
  const result = await repo.upsertSuppression(request.body.email, reason, sourceEventId)

  if (isErr(result)) {
    logger.error({ err: result.error, reason }, 'Falha ao persistir supressão de e-mail recebida via webhook Brevo')
    // The only status Brevo tries again: any 5xx, or another 4xx, discards the notice for good.
    // https://developers.brevo.com/docs/retry-mechanism
    return reply.status(HTTP_STATUS.TOO_MANY_REQUESTS).send({ ok: false })
  }

  logger.warn({ reason, sourceEventId }, 'Endereço adicionado à lista de supressão via webhook Brevo')
  return reply.status(HTTP_STATUS.OK).send({ ok: true, suppressed: true })
}
