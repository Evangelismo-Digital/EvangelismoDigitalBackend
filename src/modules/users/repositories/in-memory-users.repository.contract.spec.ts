import { InMemoryUsersRepository } from './in-memory-users.repository'
import { describeUsersRepositoryContract } from './users-repository.contract'

describeUsersRepositoryContract('in-memory double', () => new InMemoryUsersRepository())
