import { isErr } from '@common/utils/result'
import type { MarketingQueueState } from '@infra/metrics/marketing-metrics'
import { CTCT_CREDENTIAL_ID } from '@infra/providers/constant-contact/encrypted-token-store'
import type {
  ConstantContactCredentialRepository,
  StoredCredential,
} from '@modules/marketing/repositories/constant-contact-credential-repository.interface'
import type { MarketingConsentRepository } from '@modules/marketing/repositories/marketing-consent-repository.interface'
import type {
  MarketingQueueControlRepository,
  QueueGate,
} from '@modules/marketing/repositories/marketing-queue-control-repository.interface'
import { needsOperator } from './pause-marketing-queue'

/** What the alerts watch. `null` when the database does not answer: no news, rather than wrong news. */
export async function readMarketingQueueState(stores: {
  consents: MarketingConsentRepository
  control: MarketingQueueControlRepository
  credentials: ConstantContactCredentialRepository
}): Promise<MarketingQueueState | null> {
  const [gate, overdueMs, byHandMs, credential] = await Promise.all([
    stores.control.gate(),
    stores.consents.oldestDueMs(),
    stores.control.pausedByHandForMs(),
    stores.credentials.load(CTCT_CREDENTIAL_ID),
  ])
  if (isErr(gate) || isErr(overdueMs) || isErr(byHandMs) || isErr(credential)) return null

  return {
    overdueSeconds: gate.value.open ? overdueMs.value / 1000 : 0,
    pausedByHandSeconds: byHandMs.value / 1000,
    blockedReason: blockedReason(gate.value),
    tokenAgeSeconds: secondsSinceRenewal(credential.value),
  }
}

function secondsSinceRenewal(credential: StoredCredential | null): number {
  return credential?.renewedAt ? (Date.now() - credential.renewedAt.getTime()) / 1000 : 0
}

function blockedReason(gate: QueueGate): string | null {
  // Paused by hand has its own gauge: someone already knows.
  if (gate.open || gate.remainingMs === null) return null
  return needsOperator(gate.reason) ? gate.reason : null
}
