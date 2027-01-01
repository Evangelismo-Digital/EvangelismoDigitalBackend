import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import {
  outboxDomainPrismaErrorMapping,
  outboxInfraPrismaErrorMapping,
} from '@infra/outbox/repositories/errors/outbox-prisma-error-mapping'
import { PrismaOutboxRepository } from '@infra/outbox/repositories/prisma-outbox-event.repository'

export function makeOutboxRepository(dbContext = new DatabaseContext()): PrismaOutboxRepository {
  return new PrismaOutboxRepository(
    dbContext,
    new PrismaErrorMapper(outboxDomainPrismaErrorMapping),
    new PrismaErrorMapper(outboxInfraPrismaErrorMapping),
  )
}
