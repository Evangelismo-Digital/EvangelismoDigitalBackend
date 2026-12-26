import { describe, expect, it } from 'vitest'
import { settleExistingContact } from './existing-contact'

const optedInAt = new Date('2026-12-26T12:00:00.700Z')
const member = { found: true as const, onList: true, permission: 'explicit', optedOutAt: null }
const unsubscribed = (optedOutAt: string | null) => ({
  ...member,
  permission: 'unsubscribed',
  optedOutAt: optedOutAt ? new Date(optedOutAt) : null,
})

describe('settleExistingContact (the safety rule)', () => {
  it.each([
    ['someone Constant Contact does not know', { found: false as const }],
    ['a contact who is not on the list, such as one deleted earlier', { ...member, onList: false }],
    ['someone who unsubscribed before opting in again', unsubscribed('2026-12-26T11:59:59Z')],
  ])('signs up %s', (_label, contact) => {
    expect(settleExistingContact(contact, optedInAt)).toBeNull()
  })

  it.each(['explicit', 'implicit', 'pending_confirmation', null])(
    'has nothing to do for someone already on the list (%s)',
    (permission) => {
      expect(settleExistingContact({ ...member, permission }, optedInAt)).toEqual({
        status: 'SUCCEEDED',
        reason: 'already_on_list',
      })
    },
  )

  it.each([
    ['later', '2026-12-26T12:00:01Z'],
    // Constant Contact drops the milliseconds: this may well be after 12:00:00.700.
    ['in the same second', '2026-12-26T12:00:00Z'],
    ['at an unknown time', null],
  ])('respects someone who unsubscribed %s, even though they still show as a member', (_label, optedOutAt) => {
    expect(settleExistingContact(unsubscribed(optedOutAt), optedInAt)).toEqual({
      status: 'SUPERSEDED',
      reason: 'unsubscribed_after_opt_in',
    })
  })
})
