/**
 * Operator command for the marketing signup queue.
 *
 *   npm run marketing:queue -- list dead        # local
 *   node dist/marketing-queue.js list dead      # inside the production container
 *
 * See docs/constant-contact.md.
 */
import { prisma } from '@infra/database/prisma'
import { DatabaseContext } from '@infra/database/prisma/helpers/database-context'
import { closeAllRedisConnections } from '@infra/redis/clients/clients'
import { runMarketingQueueCommand } from '@modules/marketing/commands/marketing-queue-command'
import {
  closeMarketingSignupQueue,
  countWaitingMarketingJobs,
  ringMarketingWorker,
  unholdMarketingQueue,
} from '@modules/marketing/jobs/marketing-signup-queue'
import { PrismaMarketingConsentRepository } from '@modules/marketing/repositories/prisma-marketing-consent.repository'
import { PrismaMarketingQueueControlRepository } from '@modules/marketing/repositories/prisma-marketing-queue-control.repository'

async function main(): Promise<boolean> {
  try {
    return await runMarketingQueueCommand(process.argv.slice(2), {
      consents: new PrismaMarketingConsentRepository(new DatabaseContext()),
      control: new PrismaMarketingQueueControlRepository(prisma),
      queue: { countWaiting: countWaitingMarketingJobs, ring: ringMarketingWorker, unhold: unholdMarketingQueue },
      print: (line) => {
        process.stdout.write(`${line}\n`)
      },
    })
  } catch (error) {
    process.stderr.write(`Falha: ${error instanceof Error ? error.message : 'erro desconhecido'}\n`)
    return false
  } finally {
    await closeMarketingSignupQueue()
    await closeAllRedisConnections()
    await prisma.$disconnect()
  }
}

// Explicit: the application's database pool keeps idle connections, and with them the process, open.
void main().then((done) => {
  process.exit(done ? 0 : 1)
})
