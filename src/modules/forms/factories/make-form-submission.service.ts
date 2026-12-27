import { OutboxEventUseCase } from '@infra/outbox/services/outbox-event.service'
import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { PrismaFormsRepository } from '@modules/forms/repositories/prisma-forms.repository'
import { PrismaOutboxRepository } from '@infra/outbox/repositories/prisma-outbox-event.repository'
import { TransactionalUseCaseDecorator } from '@common/decorators/transactional-use-case.decorator'
import { FormsSubmissionUseCase } from '@modules/forms/services/forms-submission.service'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { formsPrismaErrorMapping } from '@modules/forms/repositories/errors/forms-prisma-error-mapping'
import { PrismaMarketingConsentRepository } from '@modules/marketing/repositories/prisma-marketing-consent.repository'
import { MarketingConsentRecorder } from '@modules/marketing/services/marketing-consent-recorder.service'
import { resolveMarketingListId } from '@infra/providers/constant-contact/constant-contact-config'
import { env } from '@config/env/index'
import {
  outboxDomainPrismaErrorMapping,
  outboxInfraPrismaErrorMapping,
} from '@infra/outbox/repositories/errors/outbox-prisma-error-mapping'

export function makeFormSubmissionUseCase() {
  // 1. Contexto de Banco de Dados (Gerenciador de Transação)
  const dbContext = new DatabaseContext()

  // 2. Mappers de erro
  const formsErrorMapper = new PrismaErrorMapper(formsPrismaErrorMapping)
  const outboxDomainErrorMapper = new PrismaErrorMapper(outboxDomainPrismaErrorMapping)
  const outboxInfraErrorMapper = new PrismaErrorMapper(outboxInfraPrismaErrorMapping)

  // 3. Repositórios (Injetamos o dbContext e os mappers)
  const formsRepository = new PrismaFormsRepository(dbContext, formsErrorMapper)
  const outboxRepository = new PrismaOutboxRepository(dbContext, outboxDomainErrorMapper, outboxInfraErrorMapper)

  // 4. Infraestrutura (Publisher usa o repositório de outbox)
  const notificationPublisher = new OutboxEventUseCase(outboxRepository)

  // 5. Consentimento de marketing, na mesma transação do formulário
  const consentRepository = new PrismaMarketingConsentRepository(dbContext)
  const consentRecorder = new MarketingConsentRecorder(consentRepository, resolveMarketingListId(env))

  // 6. Use Case Puro (Regra de Negócio)
  const useCase = new FormsSubmissionUseCase(formsRepository, notificationPublisher, {
    notificationEmailsEnabled: env.FORMS_NOTIFICATION_EMAILS_ENABLED,
    consentRecorder,
  })

  // 7. Decoração (Envolve o Use Case na Transação)
  return new TransactionalUseCaseDecorator(useCase, dbContext)
}
