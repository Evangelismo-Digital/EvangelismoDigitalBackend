import { InMemoryEmailSuppressionRepository } from './in-memory-email-suppression.repository'
import { InMemoryMailChannelControlRepository } from './in-memory-mail-channel-control.repository'
import { describeEmailSuppressionContract, describeMailChannelControlContract } from './mail-repositories.contract'

describeMailChannelControlContract('in memory', () => new InMemoryMailChannelControlRepository())
describeEmailSuppressionContract('in memory', () => new InMemoryEmailSuppressionRepository())
