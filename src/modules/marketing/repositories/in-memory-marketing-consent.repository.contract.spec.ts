import { InMemoryMarketingConsentRepository } from './in-memory-marketing-consent.repository'
import { describeMarketingConsentRepositoryContract } from './marketing-consent-repository.contract'

let now = Date.parse('2026-12-26T12:00:00Z')
let nextForm = 1

describeMarketingConsentRepositoryContract('in-memory double', {
  create: () => new InMemoryMarketingConsentRepository(() => now),
  createSubmission: () => nextForm++,
  passTime: (ms) => {
    now += ms
  },
})
