import { beforeEach, describe, expect, it, vi } from 'vitest'
import { err, isOk } from '@common/utils/result'
import { DatabaseQueryError } from '@common/errors/infrastructure/database-query-error'
import type { DueSignup, FinalStatus } from '@modules/marketing/repositories/marketing-consent-repository.interface'
import { InMemoryMarketingConsentRepository } from '@modules/marketing/repositories/in-memory-marketing-consent.repository'
import { InMemoryMarketingQueueControlRepository } from '@modules/marketing/repositories/in-memory-marketing-queue-control.repository'
import { runMarketingQueueCommand } from './marketing-queue-command'

const T0 = Date.parse('2026-12-26T12:00:00Z')
const MINUTE = 60_000
const USAGE = 'Uso: list [pending|processing|succeeded|dead|superseded] | retry <id> | retry-dead | pause | resume'

function harness() {
  const clock = () => T0
  const consents = new InMemoryMarketingConsentRepository(clock)
  const control = new InMemoryMarketingQueueControlRepository(clock)
  const printed: string[] = []
  const queue = {
    countWaiting: vi.fn(async () => 0),
    ring: vi.fn(async (_signup: DueSignup) => true),
    unhold: vi.fn(async () => {}),
  }
  const add = async (ending?: { status: FinalStatus; reason: string; httpStatus: number | null }) => {
    const n = consents.items.length + 1
    const saved = await consents.create({
      formSubmissionId: n,
      email: `secret${n}@example.com`,
      firstName: 'Segredo',
      lastName: 'Oculto',
      listId: 'list',
      source: 'forms.submit-form',
      consentTextVersion: 'v1',
    })
    if (!isOk(saved)) throw saved.error
    const { publicId } = saved.value
    if (ending) {
      const claim = await consents.claim(publicId, [0])
      if (!isOk(claim) || !claim.value.claimed) throw new Error('setup')
      await consents.finish(claim.value.signup, ending)
    }
    return publicId
  }
  return {
    consents,
    control,
    queue,
    printed,
    add,
    dead: () => add({ status: 'DEAD', reason: 'validation_rejected', httpStatus: 400 }),
    run: (...args: string[]) =>
      runMarketingQueueCommand(args, { consents, control, queue, print: (line) => printed.push(line) }),
    rung: () => queue.ring.mock.calls.map(([signup]) => signup.publicId),
    status: (id: string) => consents.items.find((item) => item.publicId === id)?.status,
  }
}

describe('npm run marketing:queue', () => {
  let h: ReturnType<typeof harness>
  beforeEach(() => {
    h = harness()
  })

  describe('list', () => {
    it('shows id, state, tries, next try and reason of every signup, and that the queue is open', async () => {
      const waiting = await h.add()
      const dead = await h.dead()

      expect(await h.run('list')).toBe(true)

      expect(h.printed[0]).toBe('Fila aberta')
      expect(h.printed.slice(1, 3).sort()).toEqual(
        [
          `${waiting}  PENDING  tentativas=0  próxima=2026-12-26T12:00:00.000Z  -  -`,
          `${dead}  DEAD  tentativas=1  próxima=-  validation_rejected  400`,
        ].sort(),
      )
      expect(h.printed[3]).toBe('2 inscrição(ões)')
    })

    it('shows when a signup on loan to a worker is due again', async () => {
      const id = await h.add()
      await h.consents.claim(id, [0])

      await h.run('list', 'processing')

      expect(h.printed[1]).toBe(`${id}  PROCESSING  tentativas=1  próxima=2026-12-26T12:02:00.000Z  -  -`)
    })

    it.each([
      ['pending', 'PENDING'],
      ['dead', 'DEAD'],
      ['succeeded', 'SUCCEEDED'],
      ['superseded', 'SUPERSEDED'],
    ])('filters by %s', async (wanted, status) => {
      await h.add()
      for (const final of ['DEAD', 'SUCCEEDED', 'SUPERSEDED'] as const) {
        await h.add({ status: final, reason: 'x', httpStatus: null })
      }

      await h.run('list', wanted)

      expect(h.printed).toHaveLength(3)
      expect(h.printed[1]).toContain(`  ${status}  `)
    })

    it.each([
      ['paused by hand', 'Fila pausada: paused_by_hand (até resume)', () => h.control.pauseByHand()],
      ['paused for a while', 'Fila pausada: throttled (mais 2 min)', () => h.control.pauseFor(MINUTE + 1, 'throttled')],
    ])('says when the queue is %s', async (_label, line, pause) => {
      await pause()

      await h.run('list')

      expect(h.printed).toEqual([line, '0 inscrição(ões)'])
    })

    it('says when there are more than it shows', async () => {
      for (let i = 0; i < 51; i++) await h.add()

      await h.run('list')

      expect(h.printed).toHaveLength(52)
      expect(h.printed[51]).toBe('50 inscrição(ões) (há mais)')
    })
  })

  describe('retry', () => {
    it('puts one dead signup back with every try available, and rings the worker for it', async () => {
      const [id, other] = [await h.dead(), await h.dead()]

      expect(await h.run('retry', id)).toBe(true)

      expect(h.consents.items.find((item) => item.publicId === id)).toMatchObject({ status: 'PENDING', attempts: 0 })
      expect(h.status(other)).toBe('DEAD')
      expect(h.rung()).toEqual([id])
      expect(h.printed).toEqual(['1 inscrição(ões) de volta à fila, com todas as tentativas'])
    })

    it('fails when that signup is not dead', async () => {
      const id = await h.add({ status: 'SUPERSEDED', reason: 'unsubscribed_after_opt_in', httpStatus: null })

      expect(await h.run('retry', id)).toBe(false)

      expect(h.status(id)).toBe('SUPERSEDED')
      expect(h.printed).toEqual(['0 inscrição(ões) de volta à fila, com todas as tentativas'])
    })

    it('retry-dead puts every dead one back, and is content when there is none', async () => {
      const ids = [await h.dead(), await h.dead()]

      expect(await h.run('retry-dead')).toBe(true)
      expect(ids.map(h.status)).toEqual(['PENDING', 'PENDING'])
      expect(h.rung().sort()).toEqual([...ids].sort())

      expect(await h.run('retry-dead')).toBe(true)
    })

    it('leaves the worker alone while the queue is paused: resuming rings for them', async () => {
      const id = await h.dead()
      await h.control.pauseByHand()

      expect(await h.run('retry', id)).toBe(true)

      expect(h.status(id)).toBe('PENDING')
      expect(h.queue.ring).not.toHaveBeenCalled()
    })
  })

  describe('pause and resume', () => {
    it('pause closes the queue until someone resumes it', async () => {
      expect(await h.run('pause')).toBe(true)

      expect(await h.control.gate()).toEqual({
        success: true,
        value: { open: false, reason: 'paused_by_hand', remainingMs: null },
      })
      expect(h.printed).toEqual([
        'Fila pausada. As inscrições continuam sendo salvas; use resume para voltar a entregar',
      ])
    })

    it('resume ends every pause, wakes the workers and rings for what was waiting', async () => {
      const id = await h.add()
      await h.control.pauseByHand()
      await h.control.pauseFor(MINUTE, 'invalid_grant')

      expect(await h.run('resume')).toBe(true)

      expect(await h.control.gate()).toEqual({ success: true, value: { open: true } })
      expect(h.queue.unhold).toHaveBeenCalledTimes(1)
      expect(h.rung()).toEqual([id])
      expect(h.printed).toEqual(['Fila reaberta'])
    })
  })

  it.each([[[]], [['apagar']], [['list', 'review']], [['retry']]])(
    'explains itself, changing nothing, when called as %j',
    async (args) => {
      const id = await h.dead()

      expect(await h.run(...args)).toBe(false)

      expect(h.printed).toEqual([USAGE])
      expect(h.status(id)).toBe('DEAD')
    },
  )

  it('never prints an address or a name', async () => {
    const id = await h.dead()
    await h.add()

    for (const args of [['list'], ['retry', id], ['retry-dead'], ['pause'], ['list'], ['resume'], ['nada']]) {
      await h.run(...args)
    }

    expect(h.printed.join('\n')).not.toMatch(/@|secret|Segredo|Oculto/)
  })

  it('stops with the error when the database fails, instead of reporting success', async () => {
    const failure = new DatabaseQueryError()
    vi.spyOn(h.control, 'pauseByHand').mockResolvedValueOnce(err(failure))

    await expect(h.run('pause')).rejects.toBe(failure)
    expect(h.printed).toEqual([])
  })
})
