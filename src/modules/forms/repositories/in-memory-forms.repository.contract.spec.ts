import { InMemoryFormsSubmissionRepository } from './in-memory-forms-submission.repository'
import { describeFormsRepositoryContract } from './forms-repository.contract'

describeFormsRepositoryContract('in-memory double', () => new InMemoryFormsSubmissionRepository())
