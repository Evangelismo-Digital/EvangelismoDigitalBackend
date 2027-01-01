import type { Worker } from 'bullmq'
import { getMailQueue } from '@infra/mail/queue/mail-queue'
import type { IMaintenanceJobData } from '@infra/outbox/interfaces/maintenance-job-data.interface'
import { makeMaintenanceDeps } from '@infra/outbox/factories/make-maintenance-deps'
import { getMaintenanceQueue } from '@infra/outbox/queue/maintenance-queue'
import { makeOutboxRepository } from '@infra/outbox/factories/make-outbox-repository'
import { closeAllRedisConnections } from '@infra/redis/clients/clients'
import { makeMarketingSignupRuntime } from '@modules/marketing/factories/make-marketing-signup-runtime'
import { startMaintenanceWorker } from '@infra/outbox/jobs/maintenance-worker'

/** The production maintenance worker on real Postgres and Redis; jobs run now instead of at night. */
export function startMaintenanceHarness() {
  const outbox = makeOutboxRepository()
  const deps = makeMaintenanceDeps(outbox, makeMarketingSignupRuntime())
  const queue = getMaintenanceQueue()
  const worker: Worker<IMaintenanceJobData> = startMaintenanceWorker(deps)

  /** Runs one scheduled job to its end and answers how many tries it took. */
  async function run(jobName: string): Promise<number> {
    const id = `test-${Date.now()}-${Math.random()}`
    const finished = new Promise<number>((resolve, reject) => {
      const done = (job: { id?: string; attemptsMade: number }) => {
        if (job.id !== id) return
        worker.off('completed', done)
        resolve(job.attemptsMade)
      }
      worker.on('completed', done)
      setTimeout(reject, 15_000, new Error(`job ${jobName} did not finish`)).unref()
    })
    await queue.add(jobName, { schedulerId: 'test' }, { jobId: id, backoff: { type: 'fixed', delay: 10 } })
    return finished
  }

  async function emptyQueues() {
    await queue.obliterate({ force: true })
    await getMailQueue().obliterate({ force: true })
  }

  async function stop() {
    await worker.close()
    await emptyQueues()
    await queue.close()
    await getMailQueue().close()
    await closeAllRedisConnections()
  }

  return { outbox, deps, queue, run, emptyQueues, stop }
}
