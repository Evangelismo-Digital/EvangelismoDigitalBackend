import { InMemoryOutboxRepository } from './in-memory-outbox.repository'
import { describeOutboxRepositoryContract } from './outbox-repository.contract'

let repository: InMemoryOutboxRepository

describeOutboxRepositoryContract('in memory', {
  create: () => {
    repository = new InMemoryOutboxRepository()
    return repository
  },
  arrange: (publicId, fields) => {
    const event = repository.items.find((item) => item.publicId === publicId)
    Object.assign(event ?? {}, fields)
  },
})
