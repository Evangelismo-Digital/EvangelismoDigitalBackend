import { InMemoryAuthenticationAuditRepository } from './in-memory-authentication-audit.repository'
import { describeAuthenticationAuditContract } from './authentication-audit-repository.contract'

let audits: InMemoryAuthenticationAuditRepository

describeAuthenticationAuditContract('in-memory double', {
  create: () => (audits = new InMemoryAuthenticationAuditRepository()),
  date: (id, createdAt) => {
    for (const audit of audits.items) if (audit.id === id) audit.createdAt = createdAt
  },
  ids: () => audits.items.map(({ id }) => id),
})
