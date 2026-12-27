import { ok, err, isErr, Result } from '@common/utils/result'
import { logger } from '@infra/logger'
import { ConstantContactError } from './errors/constant-contact-error'
import { ConstantContactTokenGrant } from './constant-contact-oauth-client'
import { ConstantContactTokens, EncryptedTokenStore, StoredTokens } from './encrypted-token-store'

/** Cross-worker mutual exclusion for the renewal; acquire-or-skip, never wait. */
export interface RefreshLock {
  acquire(): Promise<string | null>
  release(token: string): Promise<void>
}

export interface ConstantContactTokenManagerDeps {
  oauth: { refresh(refreshToken: string): Promise<Result<ConstantContactTokenGrant, ConstantContactError>> }
  store: EncryptedTokenStore
  lock: RefreshLock
  /** CTCT_REFRESH_TOKEN: the first token of an environment, or its replacement after a new approval. */
  seed: string | undefined
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/** A token this close to expiry is no longer handed out. */
const LAST_MINUTE_MS = 60_000
/** The sweep renews this far ahead, so a failed renewal has an hour of retries before anyone notices. */
const RENEW_AHEAD_MS = 60 * 60 * 1000
const SAVE_TRIES = 3
const SAVE_RETRY_MS = 200

type Tokens = Result<ConstantContactTokens, ConstantContactError>

/** A refresh token to try, and the row version it replaces (`null` = no row yet). */
interface RenewalSource {
  refreshToken: string
  version: number | null
}

/**
 * Keeps Constant Contact's tokens valid with nobody involved.
 *
 * The tokens live encrypted in the database and are shared: a restarted or extra
 * worker uses the current access token instead of asking for another. Renewals run
 * one at a time across workers, under a Redis lock, and every save is a
 * compare-and-swap — so even if the lock is lost (a Redis restart), the slower
 * worker adopts what the faster one saved.
 *
 * `renewAhead`, called by the 5-minute sweep, renews before expiry whether or not
 * anyone signs up. That also keeps the refresh token in use: Constant Contact
 * expires one left unused for 180 days.
 *
 * A person is needed only when the refresh token itself is refused.
 */
export class ConstantContactTokenManager {
  private current: ConstantContactTokens | null = null
  /** Refused by the API before its expiry, though the database may still hold it as valid. */
  private refusedToken: string | null = null
  /** Renewed but not saved yet: the only copy, so it must be used and saved again. */
  private unsaved: { tokens: ConstantContactTokens; version: number | null } | null = null
  private inflight: Promise<Tokens> | null = null
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>

  constructor(private readonly deps: ConstantContactTokenManagerDeps) {
    this.now = deps.now ?? Date.now
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  async getAccessToken(): Promise<Result<string, ConstantContactError>> {
    const usable = this.usable(this.current, LAST_MINUTE_MS)
    if (usable) return ok(usable)

    const tokens = await this.obtain(LAST_MINUTE_MS)
    return isErr(tokens) ? tokens : ok(tokens.value.access?.token ?? '')
  }

  async renewAhead(): Promise<Result<void, ConstantContactError>> {
    if (this.unsaved) await this.save(this.unsaved.tokens, this.unsaved.version)

    const tokens = await this.obtain(RENEW_AHEAD_MS)
    return isErr(tokens) ? tokens : ok(undefined)
  }

  /** After a 401. A no-op when this worker has already moved on to another token. */
  invalidate(refusedToken: string): void {
    if (this.current?.access?.token === refusedToken) {
      this.current = null
      this.refusedToken = refusedToken
    }
  }

  /** One request at a time per process, shared by every caller waiting for it. */
  private obtain(marginMs: number): Promise<Tokens> {
    this.inflight ??= this.sharedOrRenewed(marginMs).finally(() => {
      this.inflight = null
    })
    return this.inflight
  }

  private async sharedOrRenewed(marginMs: number): Promise<Tokens> {
    const shared = await this.shared(marginMs)
    if (isErr(shared) || shared.value.usable) return shared

    const lock = await this.deps.lock.acquire()
    if (!lock) return err(new ConstantContactError('refresh_in_progress'))
    try {
      // Again, under the lock: another worker may have renewed while this one waited.
      const latest = await this.shared(marginMs)
      if (isErr(latest) || latest.value.usable) return latest
      return await this.renew(latest.value.stored)
    } finally {
      await this.deps.lock.release(lock)
    }
  }

  /** What the database holds, adopted when its access token is good for long enough. */
  private async shared(
    marginMs: number,
  ): Promise<Result<ConstantContactTokens & { usable: boolean; stored: StoredTokens | null }, ConstantContactError>> {
    const stored = await this.deps.store.load()
    if (isErr(stored)) return stored

    const usable = this.usable(stored.value, marginMs) !== null
    if (usable) this.current = stored.value
    const tokens = stored.value ?? { refreshToken: '', access: null, renewedAt: null }
    return ok({ ...tokens, usable, stored: stored.value })
  }

  private async renew(stored: StoredTokens | null): Promise<Tokens> {
    const source = this.source(stored)
    if (!source) return err(new ConstantContactError('missing_refresh_token'))

    const renewed = await this.renewWith(source)
    if (!isErr(renewed) || renewed.error.reason !== 'invalid_grant') return renewed

    const another = await this.anotherSource(source.refreshToken)
    return another ? this.renewWith(another) : renewed
  }

  private source(stored: StoredTokens | null): RenewalSource | null {
    const newestFirst = [this.unsaved?.tokens.refreshToken, stored?.refreshToken, this.deps.seed]
    const refreshToken = newestFirst.find(Boolean)
    return refreshToken ? { refreshToken, version: stored ? stored.version : null } : null
  }

  private async renewWith({ refreshToken, version }: RenewalSource): Promise<Tokens> {
    const grant = await this.deps.oauth.refresh(refreshToken)
    if (isErr(grant)) return grant

    const renewedAt = this.now()
    const tokens: ConstantContactTokens = {
      refreshToken: grant.value.refreshToken ?? refreshToken,
      access: { token: grant.value.accessToken, expiresAt: new Date(renewedAt + grant.value.expiresInMs) },
      renewedAt: new Date(renewedAt),
    }
    this.current = tokens
    await this.save(tokens, version)
    return ok(this.current)
  }

  /** After a refusal: a token saved meanwhile by another worker, or a new one put in the settings. */
  private async anotherSource(refused: string): Promise<RenewalSource | null> {
    const latest = await this.deps.store.load()
    if (isErr(latest)) return null

    const refreshToken = [latest.value?.refreshToken, this.deps.seed].find((token) => token && token !== refused)
    if (!refreshToken) return null

    logger.warn('Constant Contact recusou o refresh token; tentando o mais recente salvo ou configurado')
    return { refreshToken, version: latest.value?.version ?? null }
  }

  private async save(tokens: ConstantContactTokens, version: number | null): Promise<void> {
    for (let attempt = 1; attempt <= SAVE_TRIES; attempt++) {
      const saved = await this.deps.store.save(tokens, version)
      if (!isErr(saved)) {
        this.unsaved = null
        if (saved.value === null) await this.adoptWinner()
        return
      }
      if (attempt < SAVE_TRIES) await this.sleep(SAVE_RETRY_MS * attempt)
    }

    this.unsaved = { tokens, version }
    logger.error(
      'Constant Contact: tokens renovados ainda não foram salvos no banco; a próxima varredura tenta de novo',
    )
  }

  /** Another worker saved first: everyone uses theirs. */
  private async adoptWinner(): Promise<void> {
    const winner = await this.deps.store.load()
    if (!isErr(winner) && this.usable(winner.value, LAST_MINUTE_MS)) this.current = winner.value
  }

  /** The access token, when it was not refused and lasts beyond the margin. */
  private usable(tokens: ConstantContactTokens | null, marginMs: number): string | null {
    if (!tokens?.access || tokens.access.token === this.refusedToken) return null

    const remainingMs = tokens.access.expiresAt.getTime() - this.now()
    return remainingMs > Math.min(marginMs, lifetimeMs(tokens.access.expiresAt, tokens.renewedAt) / 4)
      ? tokens.access.token
      : null
  }
}

/** A token with a short life gets a margin of a quarter of it, or it would never count as usable. */
function lifetimeMs(expiresAt: Date, renewedAt: Date | null): number {
  return expiresAt.getTime() - (renewedAt?.getTime() ?? 0)
}
