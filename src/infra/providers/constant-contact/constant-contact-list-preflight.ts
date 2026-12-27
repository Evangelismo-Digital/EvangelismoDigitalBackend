import { ok, err, isErr, Result } from '@common/utils/result'
import { ConstantContactError } from './errors/constant-contact-error'

/** Case-sensitive, exactly as the list exists in the account. */
export const CTCT_EXPECTED_LIST_NAME = 'ApologetIA'
const VERIFIED_FOR_MS = 10 * 60 * 1000

interface ListReader {
  getList(accessToken: string, listId: string): Promise<Result<{ listId: string; name: string }, ConstantContactError>>
  isListActive(accessToken: string, listId: string): Promise<Result<boolean, ConstantContactError>>
}

/**
 * Read-only check, in the worker, before any write: the configured list is
 * reachable with this account's token (a list from another account answers
 * 404), is named exactly "ApologetIA", and is in the ACTIVE collection — the
 * single-list response is not assumed to carry a status. Only a success is
 * cached; a mismatch or a failure is checked again on the next event.
 */
export class ConstantContactListPreflight {
  private verifiedUntil = 0

  constructor(
    private readonly api: ListReader,
    private readonly listId: string,
    private readonly now: () => number = Date.now,
  ) {}

  async verify(accessToken: string): Promise<Result<void, ConstantContactError>> {
    if (this.now() < this.verifiedUntil) return ok(undefined)

    const matched = await this.check(accessToken)
    if (isErr(matched)) return matched
    if (!matched.value) return err(new ConstantContactError('target_mismatch'))

    this.verifiedUntil = this.now() + VERIFIED_FOR_MS
    return ok(undefined)
  }

  /** Whether id, exact name and active status all match; a provider failure is returned as is. */
  private async check(accessToken: string): Promise<Result<boolean, ConstantContactError>> {
    const list = await this.api.getList(accessToken, this.listId)
    if (isErr(list)) return list
    if (list.value.listId !== this.listId || list.value.name !== CTCT_EXPECTED_LIST_NAME) return ok(false)

    return this.api.isListActive(accessToken, this.listId)
  }
}
