import { describe, expect, it, vi } from 'vitest'
import { isErr, Result } from '@common/utils/result'
import { ConstantContactError } from './errors/constant-contact-error'
import { ConstantContactAdmission, type ConstantContactRedis, CTCT_DAILY_LIMIT } from './constant-contact-admission'

function harness(perSecond: () => Promise<boolean> = async () => true) {
  const clock = { now: Date.parse('2026-12-21T12:00:00Z') }
  const counts = new Map<string, number>()
  const expiries = new Map<string, number>()
  const exec = vi.fn(async (key: string, expiresAt: number): Promise<[Error | null, unknown][] | null> => {
    counts.set(key, (counts.get(key) ?? 0) + 1)
    expiries.set(key, expiresAt)
    return [
      [null, counts.get(key)],
      [null, 1],
    ]
  })
  const redis = {
    multi: () => ({
      incr: (key: string) => ({ pexpireat: (_: string, expiresAt: number) => ({ exec: () => exec(key, expiresAt) }) }),
    }),
  } as unknown as ConstantContactRedis
  const sleep = vi.fn(async () => {})
  return {
    admission: new ConstantContactAdmission(redis, perSecond, () => clock.now, sleep),
    exec,
    counts,
    expiries,
    clock,
    sleep,
  }
}

const reason = (result: Result<void, ConstantContactError>) => (isErr(result) ? result.error.reason : 'admitted')

describe('ConstantContactAdmission', () => {
  it('counts each request against the UTC day, expiring the counter an hour after the day ends', async () => {
    const { admission, counts, expiries } = harness()

    expect(reason(await admission.admit())).toBe('admitted')
    await admission.admit()

    expect(counts.get('ctct:requests:2026-12-21')).toBe(2)
    expect(expiries.get('ctct:requests:2026-12-21')).toBe(Date.parse('2026-12-22T01:00:00Z'))
  })

  it('admits the 10,000th request of the day and refuses the next until 00:00 UTC', async () => {
    const { admission, counts, clock } = harness()
    counts.set('ctct:requests:2026-12-21', 9_999)

    expect(CTCT_DAILY_LIMIT).toBe(10_000)
    expect(reason(await admission.admit())).toBe('admitted')
    const refused = await admission.admit()

    expect(isErr(refused) && refused.error).toMatchObject({ reason: 'quota_exceeded', retryAfterMs: 12 * 3_600_000 })
    clock.now = Date.parse('2026-12-22T00:00:01Z')
    expect(reason(await admission.admit())).toBe('admitted')
  })

  it('waits its turn when the shared per-second budget is briefly spent', async () => {
    const perSecond = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true)
    const { admission, sleep } = harness(perSecond)

    expect(reason(await admission.admit())).toBe('admitted')
    expect(sleep.mock.calls).toEqual([[300], [300]])
  })

  it('gives its turn up after 5 refusals, having counted and sent nothing', async () => {
    const perSecond = vi.fn(async () => false)
    const { admission, exec, sleep } = harness(perSecond)

    expect(reason(await admission.admit())).toBe('rate_limited_locally')
    expect(perSecond).toHaveBeenCalledTimes(5)
    expect(sleep).toHaveBeenCalledTimes(4)
    expect(exec).not.toHaveBeenCalled()
  })

  it.each([
    ['is unreachable', () => Promise.reject(new Error('redis down'))],
    ['refuses the command', () => Promise.resolve<[Error, unknown][]>([[new Error('OOM'), undefined]])],
    ['drops the transaction', () => Promise.resolve(null)],
  ])('sends nothing while Redis %s', async (_, reply) => {
    const { admission, exec } = harness()
    exec.mockImplementationOnce(reply)

    expect(reason(await admission.admit())).toBe('gate_unavailable')
  })
})
