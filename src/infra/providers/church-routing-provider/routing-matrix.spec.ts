import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { acceptsMatrixStatus, allUnreachable, readMatrixRow } from './routing-matrix'

const distance = fc.oneof(fc.double({ min: 0, max: 1e4, noNaN: true }), fc.constant(null), fc.constant(undefined))

describe('routing-matrix', () => {
  describe('readMatrixRow', () => {
    it('always returns exactly one result per destination, whatever the row length', () => {
      fc.assert(
        fc.property(fc.array(distance), fc.nat(50), (row, count) => {
          expect(readMatrixRow(200, row, count)).toHaveLength(count)
        }),
      )
    })

    it('keeps every present distance — including 0 — and turns missing ones into null', () => {
      fc.assert(
        fc.property(fc.array(distance), fc.nat(50), (row, count) => {
          readMatrixRow(200, row, count).forEach((result, index) => {
            expect(result).toEqual({ distance: row[index] ?? null, status: 0 })
          })
        }),
      )
    })

    it('does not mistake a zero-length route for an unreachable one', () => {
      expect(readMatrixRow(200, [0], 1)).toEqual([{ distance: 0, status: 0 }])
    })
  })

  describe('allUnreachable', () => {
    it('marks every destination as a 404 with no distance', () => {
      fc.assert(
        fc.property(fc.nat(50), (count) => {
          expect(allUnreachable(count)).toEqual(Array.from({ length: count }, () => ({ distance: null, status: 404 })))
        }),
      )
    })
  })

  describe('acceptsMatrixStatus', () => {
    it('accepts exactly the 2xx range plus 404', () => {
      fc.assert(
        fc.property(fc.integer({ min: 100, max: 599 }), (status) => {
          expect(acceptsMatrixStatus(status)).toBe((status >= 200 && status < 300) || status === 404)
        }),
      )
    })
  })
})
