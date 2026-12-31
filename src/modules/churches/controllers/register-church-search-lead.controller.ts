import { FastifyReply } from 'fastify'
import { ZodRequest } from '@common/types/zod-request'
import { churchSearchLeadBodySchema } from '@modules/churches/dto/church-search-lead.dto'
import { makeRegisterChurchSearchLeadUseCase } from '@modules/churches/factories/make-register-church-search-lead.service'
import { enqueueOutboxDispatch } from '@infra/outbox/queue/outbox-dispatch-queue'
import { isErr } from '@common/utils/result'
import { HttpErrorMapper } from '@common/filters/http-error-mapper'
import { HTTP_STATUS } from '@common/constants/http-status'

export async function registerChurchSearchLead(
  request: ZodRequest<{ body: typeof churchSearchLeadBodySchema }>,
  reply: FastifyReply,
) {
  const useCase = makeRegisterChurchSearchLeadUseCase()
  const result = await useCase.execute(request.body)

  if (isErr(result)) {
    return HttpErrorMapper.map(result.error, reply)
  }

  void enqueueOutboxDispatch(result.value)

  return reply.code(HTTP_STATUS.ACCEPTED).send({ ok: true })
}
