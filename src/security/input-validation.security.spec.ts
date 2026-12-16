import { randomInt } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from 'app'
import { call, createUser, tokenFor, uniqueTag } from './support'

/**
 * Found by Schemathesis: a church was created at longitude 0 from `"lon": null`,
 * because the coordinates were coerced (null → 0, "" → 0, true → 1).
 */

beforeAll(async () => {
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

/** A coordinate no other church has (duplicates are refused by name or by position). */
const somewhere = (base: number) => base + randomInt(0, 1_000_000) / 10_000_000

function church(coordinates: Record<string, unknown>) {
  const tag = uniqueTag()
  return { name: `Igreja ${tag}`, address: `Rua ${tag}, 100 - Centro, Niterói - RJ`, ...coordinates }
}

describe('church creation', () => {
  it.each([
    ['null', null],
    ['an empty string', ''],
    ['a boolean', true],
    ['an array', []],
    ['text', 'norte'],
  ])('refuses %s as a coordinate', async (_, value) => {
    const admin = await createUser('ADMIN')

    const response = await call({
      method: 'POST',
      url: '/churches/create',
      token: tokenFor(admin),
      payload: church({ lat: somewhere(-22.9), lon: value }),
    })

    expect(response.statusCode).toBe(400)
  })

  it('still accepts coordinates sent as numbers or numeric text', async () => {
    const admin = await createUser('ADMIN')

    const asNumbers = await call({
      method: 'POST',
      url: '/churches/create',
      token: tokenFor(admin),
      payload: church({ lat: somewhere(-22.9), lon: somewhere(-43.1) }),
    })
    const asText = await call({
      method: 'POST',
      url: '/churches/create',
      token: tokenFor(admin),
      payload: church({ lat: String(somewhere(-22.9)), lon: String(somewhere(-43.1)) }),
    })

    expect([asNumbers.statusCode, asText.statusCode]).toEqual([201, 201])
  })
})
