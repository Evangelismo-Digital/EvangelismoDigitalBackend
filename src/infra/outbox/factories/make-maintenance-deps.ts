import { AnalyticsRetention } from '@infra/outbox/jobs/analytics-retention'
import type { MaintenanceDeps } from '@infra/outbox/jobs/maintenance-worker'
import { OutboxMaintenance } from '@infra/outbox/jobs/outbox-maintenance'
import { PrismaMaintenanceRunRepository } from '@infra/outbox/repositories/maintenance-run.repository'
import type { IOutboxRepository } from '@infra/outbox/repositories/outbox-repository.interface'
import { PrismaAnalyticsRepository } from '@modules/analytics/repositories/prisma-analytics.repository'
import { PrismaErrorMapper } from '@infra/database/prisma/utils/prisma-error-mapper'
import { PrismaAuthenticationAuditRepository } from '@modules/auth/repositories/prisma-authentication-audit.repository'
import { LoginDataRetention } from '@modules/auth/services/login-data-retention.service'
import { usersPrismaErrorMapping } from '@modules/users/repositories/errors/users-prisma-error-mapping'
import { PrismaUsersRepository } from '@modules/users/repositories/prisma-users.repository'
import type { MarketingSignupRuntime } from '@modules/marketing/factories/make-marketing-signup-runtime'

/** Everything the scheduled jobs of the worker clean up, recover or renew. */
export function makeMaintenanceDeps(
  outboxRepository: IOutboxRepository,
  marketing: MarketingSignupRuntime,
): MaintenanceDeps {
  return {
    runs: new PrismaMaintenanceRunRepository(),
    maintenance: new OutboxMaintenance(outboxRepository),
    analyticsRetention: new AnalyticsRetention(new PrismaAnalyticsRepository()),
    loginData: new LoginDataRetention(
      new PrismaAuthenticationAuditRepository(),
      new PrismaUsersRepository(new PrismaErrorMapper(usersPrismaErrorMapping)),
    ),
    marketing: { sweep: () => marketing.queue.sweep(), eraseFinished: () => marketing.eraseFinished() },
  }
}
