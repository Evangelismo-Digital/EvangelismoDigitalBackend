import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { PrismaOutboxRepository } from '@infra/outbox/repositories/prisma-outbox-event.repository'
import {
  outboxDomainPrismaErrorMapping,
  outboxInfraPrismaErrorMapping,
} from '@infra/outbox/repositories/errors/outbox-prisma-error-mapping'
import { OutboxEventUseCase } from '@infra/outbox/services/outbox-event.service'
import { RegisterChurchSearchLeadUseCase } from '@modules/churches/services/register-church-search-lead.service'

export function makeRegisterChurchSearchLeadUseCase() {
  const dbContext = new DatabaseContext()
  const outboxRepository = new PrismaOutboxRepository(
    dbContext,
    new PrismaErrorMapper(outboxDomainPrismaErrorMapping),
    new PrismaErrorMapper(outboxInfraPrismaErrorMapping),
  )
  const outboxEventUseCase = new OutboxEventUseCase(outboxRepository)

  return new RegisterChurchSearchLeadUseCase(outboxEventUseCase)
}
