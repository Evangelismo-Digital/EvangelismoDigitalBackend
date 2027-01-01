import { ZodRequest } from '@common/types/zod-request'
import { FastifyReply } from 'fastify'
import { formsSchema } from '@modules/forms/dto/forms.dto'
import { makeFormSubmissionUseCase } from '@modules/forms/factories/make-form-submission.service'
import { logger } from '@infra/logger'
import { enqueueOutboxDispatch } from '@infra/outbox/queue/outbox-dispatch-queue'
import { FormAlreadyExistsError } from '@modules/forms/errors/form-already-exists-error'
import { ringMarketingWorker } from '@modules/marketing/jobs/marketing-signup-queue'
import { isErr } from '@common/utils/result'
import { HttpErrorMapper } from '@common/filters/http-error-mapper'
import { HTTP_STATUS } from '@common/constants/http-status'

export async function formSubmission(request: ZodRequest<{ body: typeof formsSchema }>, reply: FastifyReply) {
  // 1. Validação de Entrada (Zod)
  const data = request.body

  // 2. Fábrica (Cria o Use Case com o Decorator Transacional)
  const formSubmissionUseCase = makeFormSubmissionUseCase()

  // 3. Execução
  const result = await formSubmissionUseCase.execute({
    ...data,
    ipAddress: request.ip,
  })

  // 4. Tratamento de erro (HTTP Errors)
  if (isErr(result)) {
    return HttpErrorMapper.map(result.error, reply)
  }

  // Depois do commit e sem esperar: a inscrição já está salva, e a varredura cobre
  // um aviso perdido. Vale também para quem já enviou o formulário antes.
  if (result.value.marketingSignup) {
    void ringMarketingWorker(result.value.marketingSignup)
  }

  if (result.value.kind === 'already_submitted') {
    return HttpErrorMapper.map(new FormAlreadyExistsError(), reply)
  }

  // 5. Sucesso
  const { sanitizedFormSubmission, outboxEvents } = result.value

  for (const event of outboxEvents) {
    void enqueueOutboxDispatch(event)
  }

  // Só identificadores: o formulário traz dados pessoais e, com consentimento, religiosos.
  logger.info({ outboxEventIds: outboxEvents.map((event) => event.publicId) }, 'Formulário recebido com sucesso')

  return reply.code(HTTP_STATUS.CREATED).send({
    sanitizedFormSubmission,
  })
}
