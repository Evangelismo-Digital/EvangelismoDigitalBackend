import { InMemoryConstantContactCredentialRepository } from './in-memory-constant-contact-credential.repository'
import { describeConstantContactCredentialRepositoryContract } from './constant-contact-credential-repository.contract'

describeConstantContactCredentialRepositoryContract('in-memory double', {
  create: () => new InMemoryConstantContactCredentialRepository(),
})
