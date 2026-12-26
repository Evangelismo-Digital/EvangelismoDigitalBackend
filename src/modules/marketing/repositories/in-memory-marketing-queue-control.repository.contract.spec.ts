import { InMemoryMarketingQueueControlRepository } from './in-memory-marketing-queue-control.repository'
import { describeMarketingQueueControlContract } from './marketing-queue-control-repository.contract'

let now = Date.parse('2026-12-26T12:00:00Z')

describeMarketingQueueControlContract('in-memory double', {
  create: () => new InMemoryMarketingQueueControlRepository(() => now),
  passTime: (ms) => {
    now += ms
  },
})
