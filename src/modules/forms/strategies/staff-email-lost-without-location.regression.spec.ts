/**
 * Regression — the staff e-mail of a "decision for Christ" without a location was never sent.
 *
 * What broke: the location is optional, and the form stores one left out as `null`.
 * The e-mail accepted only a missing key or a string, so `null` made it an invalid
 * payload: the outbox event failed permanently and nobody was told of the decision.
 *
 * Defect: CTCT-SIGNUP-8 (older than the marketing work; found while testing it).
 */
import { describe, expect, it } from 'vitest'
import { isErr, isOk } from '@common/utils/result'
import type { FormPayload } from '@modules/forms/dto/form-payload.type'
import { DecisionForChristEmailStrategy } from './decision-for-christ-email.strategy'

const form = { name: 'Maria', lastName: 'Souza', email: 'maria@example.com', decisaoPorCristo: true, phone: null }
const staffEmail = (location: unknown) =>
  new DecisionForChristEmailStrategy().buildStaffEmail({ ...form, location } as FormPayload)

describe('the staff e-mail of a decision for Christ', () => {
  it.each([[null], [undefined], ['']])('is sent with the location %j, saying it was not given', async (location) => {
    const email = await staffEmail(location)

    expect(isOk(email)).toBe(true)
    expect(isOk(email) && email.value.html).toMatch(/Local:<\/strong>\s*(<!-- -->)?não informado/)
  })

  // Counterweights: a real location is shown, and a corrupt payload is still refused.
  it('shows the location when there is one', async () => {
    const email = await staffEmail('Niterói')

    expect(isOk(email) && email.value.html).toContain('Niterói')
    expect(isOk(email) && email.value.html).not.toContain('não informado')
  })

  it('still refuses a location that is not text', async () => {
    expect(isErr(await staffEmail(99))).toBe(true)
  })
})
