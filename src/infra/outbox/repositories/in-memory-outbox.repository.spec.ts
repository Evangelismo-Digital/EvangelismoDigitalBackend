import { describe, it, expect, beforeEach } from 'vitest'
import { InMemoryOutboxRepository } from './in-memory-outbox.repository'
import { IOutBoxEventInputData, IOutboxEventStatus } from '@infra/outbox/repositories/outbox-repository.interface'
import { isErr, isOk, Result } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { FormPayload } from '@modules/forms/dto/form-payload.type'
import { OUTBOX_EVENT_TYPES } from '@infra/outbox/interfaces/outbox-event-input'

const payload: FormPayload = { name: 'João', email: 'joao@test.com' }

function makeInput(): IOutBoxEventInputData {
  return {
    status: IOutboxEventStatus.PENDING,
    type: OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED,
    payload,
  }
}

function makeExpirableInput(expiresAt: Date): IOutBoxEventInputData {
  return {
    status: IOutboxEventStatus.PENDING,
    type: OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED,
    payload: {
      userPublicId: 'user-1',
      name: 'João',
      email: 'joao@test.com',
      token: 'token-cru',
      tokenExpiresAt: expiresAt.toISOString(),
    },
    expiresAt,
  }
}

describe('InMemoryOutboxRepository (contrato da máquina de estados)', () => {
  let repository: InMemoryOutboxRepository

  beforeEach(() => {
    repository = new InMemoryOutboxRepository()
  })

  describe('create', () => {
    it('cria evento PENDING com attempts 0, occurredAt definido e publicId único', async () => {
      const first = await repository.create(makeInput())
      const second = await repository.create(makeInput())

      expect(isOk(first)).toBe(true)
      expect(isOk(second)).toBe(true)
      if (!isOk(first) || !isOk(second)) return

      expect(first.value.status).toBe(IOutboxEventStatus.PENDING)
      expect(first.value.attempts).toBe(0)
      expect(first.value.dispatchVersion).toBe(0)
      expect(first.value.occurredAt).toBeInstanceOf(Date)
      expect(first.value.sendingAt).toBeUndefined()
      expect(first.value.nextAttemptAt).toBeUndefined()
      expect(first.value.failedAt).toBeUndefined()
      expect(first.value.lastErrorCode).toBeUndefined()
      expect(first.value.pendingRecipients).toEqual([])
      expect(first.value.permanentRecipientKeys).toEqual([])
      expect(first.value.publicId).not.toBe(second.value.publicId)
    })

    it('persiste expiresAt para eventos expiráveis e deixa undefined para eventos de formulário', async () => {
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000)
      const expirable = await repository.create(makeExpirableInput(expiresAt))
      const form = await repository.create(makeInput())

      expect(isOk(expirable)).toBe(true)
      expect(isOk(form)).toBe(true)
      if (!isOk(expirable) || !isOk(form)) return

      expect(expirable.value.expiresAt).toEqual(expiresAt)
      expect(form.value.expiresAt).toBeUndefined()
    })
  })

  describe('updateStatus', () => {
    it('transição para SENDING seta sendingAt e incrementa attempts a cada ciclo', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')
      const { publicId } = created.value

      await repository.updateStatus(publicId, IOutboxEventStatus.SENDING)
      expect(repository.items[0].attempts).toBe(1)
      expect(repository.items[0].sendingAt).toBeInstanceOf(Date)

      await repository.updateStatus(publicId, IOutboxEventStatus.PENDING)
      await repository.updateStatus(publicId, IOutboxEventStatus.SENDING)
      expect(repository.items[0].attempts).toBe(2)
    })

    it('reversão para PENDING limpa sendingAt e preserva attempts', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')
      const { publicId } = created.value

      await repository.updateStatus(publicId, IOutboxEventStatus.SENDING)
      await repository.updateStatus(publicId, IOutboxEventStatus.PENDING)

      expect(repository.items[0].status).toBe(IOutboxEventStatus.PENDING)
      expect(repository.items[0].sendingAt).toBeUndefined()
      expect(repository.items[0].attempts).toBe(1)
    })

    it('transição para FAILED limpa sendingAt e mantém a linha (estado terminal)', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')
      const { publicId } = created.value

      await repository.updateStatus(publicId, IOutboxEventStatus.SENDING)
      const result = await repository.updateStatus(publicId, IOutboxEventStatus.FAILED)

      expect(isOk(result)).toBe(true)
      expect(repository.items).toHaveLength(1)
      expect(repository.items[0].status).toBe(IOutboxEventStatus.FAILED)
      expect(repository.items[0].sendingAt).toBeUndefined()
    })

    it('retorna err para publicId desconhecido', async () => {
      const result = await repository.updateStatus('nao-existe', IOutboxEventStatus.SENDING)

      expect(isErr(result)).toBe(true)
    })
  })

  describe('updatePendingRecipients', () => {
    it('persiste o subconjunto de destinatários pendentes na linha', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')
      const { publicId } = created.value

      const result = await repository.updatePendingRecipients(publicId, ['staff@test.com'])

      expect(isOk(result)).toBe(true)
      expect(repository.items[0].pendingRecipients).toEqual(['staff@test.com'])
    })

    it('retorna err para publicId desconhecido', async () => {
      const result = await repository.updatePendingRecipients('nao-existe', ['a@test.com'])

      expect(isErr(result)).toBe(true)
    })

    it('retorna err quando a falha é injetada', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')
      repository.shouldFailOn.updatePendingRecipients = true

      const result = await repository.updatePendingRecipients(created.value.publicId, ['a@test.com'])

      expect(isErr(result)).toBe(true)
    })
  })

  describe('delete', () => {
    it('remove a linha e é idempotente (segunda deleção é sucesso, semântica P2025)', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')
      const { publicId } = created.value

      const first = await repository.delete(publicId)
      const second = await repository.delete(publicId)

      expect(isOk(first)).toBe(true)
      expect(isOk(second)).toBe(true)
      expect(repository.items).toHaveLength(0)
    })
  })

  describe('findPending', () => {
    it('retorna apenas PENDING, ordenado por occurredAt asc, respeitando o limite', async () => {
      const a = await repository.create(makeInput())
      const b = await repository.create(makeInput())
      const c = await repository.create(makeInput())
      const d = await repository.create(makeInput())
      if (!isOk(a) || !isOk(b) || !isOk(c) || !isOk(d)) throw new Error('setup')

      // ordena deterministicamente e move um para SENDING e outro para FAILED
      repository.items[0].occurredAt = new Date('2026-01-01')
      repository.items[1].occurredAt = new Date('2026-01-02')
      repository.items[2].occurredAt = new Date('2026-01-03')
      repository.items[3].occurredAt = new Date('2026-01-04')
      await repository.updateStatus(b.value.publicId, IOutboxEventStatus.SENDING)
      await repository.updateStatus(c.value.publicId, IOutboxEventStatus.FAILED)

      const result = await repository.findPending(1)

      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toHaveLength(1)
      expect(result.value[0].publicId).toBe(a.value.publicId)

      const all = await repository.findPending(10)
      if (!isOk(all)) throw new Error('setup')
      expect(all.value.map((e) => e.publicId)).toEqual([a.value.publicId, d.value.publicId])
    })
  })

  describe('findStuck', () => {
    it('retorna apenas SENDING com sendingAt <= corte, respeitando o limite', async () => {
      const fresh = await repository.create(makeInput())
      const oldA = await repository.create(makeInput())
      const oldB = await repository.create(makeInput())
      const pending = await repository.create(makeInput())
      if (!isOk(fresh) || !isOk(oldA) || !isOk(oldB) || !isOk(pending)) throw new Error('setup')

      await repository.updateStatus(fresh.value.publicId, IOutboxEventStatus.SENDING)
      await repository.updateStatus(oldA.value.publicId, IOutboxEventStatus.SENDING)
      await repository.updateStatus(oldB.value.publicId, IOutboxEventStatus.SENDING)

      const past = new Date(Date.now() - 60 * 60 * 1000)
      repository.items.find((e) => e.publicId === oldA.value.publicId)!.sendingAt = past
      repository.items.find((e) => e.publicId === oldB.value.publicId)!.sendingAt = new Date(past.getTime() + 1000)

      const cutoff = new Date(Date.now() - 30 * 60 * 1000)

      const limited = await repository.findStuck(cutoff, 1)
      expect(isOk(limited)).toBe(true)
      if (!isOk(limited)) return
      expect(limited.value).toHaveLength(1)
      expect(limited.value[0].publicId).toBe(oldA.value.publicId)

      const all = await repository.findStuck(cutoff, 10)
      if (!isOk(all)) throw new Error('setup')
      expect(all.value.map((e) => e.publicId)).toEqual([oldA.value.publicId, oldB.value.publicId])
    })

    it('não retorna eventos revertidos para PENDING mesmo que já tenham sido SENDING (regressão sendingAt obsoleto)', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')
      const { publicId } = created.value

      await repository.updateStatus(publicId, IOutboxEventStatus.SENDING)
      repository.items[0].sendingAt = new Date(Date.now() - 60 * 60 * 1000)
      await repository.updateStatus(publicId, IOutboxEventStatus.PENDING)

      const result = await repository.findStuck(new Date(), 10)

      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toHaveLength(0)
    })
  })

  describe('deleteExpired', () => {
    it('remove apenas eventos com expiresAt <= agora (limite inclusivo) e retorna a contagem', async () => {
      const now = new Date()
      const past = await repository.create(makeExpirableInput(new Date(now.getTime() - 1000)))
      const boundary = await repository.create(makeExpirableInput(now))
      const future = await repository.create(makeExpirableInput(new Date(now.getTime() + 60_000)))
      const form = await repository.create(makeInput())
      if (!isOk(past) || !isOk(boundary) || !isOk(future) || !isOk(form)) throw new Error('setup')

      const result = await repository.deleteExpired(now, 50)

      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(2)
      expect(repository.items.map((e) => e.publicId)).toEqual([future.value.publicId, form.value.publicId])
    })

    it('remove eventos expirados em qualquer status', async () => {
      const expired = await repository.create(makeExpirableInput(new Date(Date.now() - 1000)))
      if (!isOk(expired)) throw new Error('setup')
      await repository.updateStatus(expired.value.publicId, IOutboxEventStatus.SENDING)

      const result = await repository.deleteExpired(new Date(), 50)

      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(1)
      expect(repository.items).toHaveLength(0)
    })

    it('remove no máximo batchSize eventos, ordenados por expiresAt asc', async () => {
      const now = new Date()
      const a = await repository.create(makeExpirableInput(new Date(now.getTime() - 3000)))
      const b = await repository.create(makeExpirableInput(new Date(now.getTime() - 2000)))
      const c = await repository.create(makeExpirableInput(new Date(now.getTime() - 1000)))
      if (!isOk(a) || !isOk(b) || !isOk(c)) throw new Error('setup')

      const firstBatch = await repository.deleteExpired(now, 2)
      expect(isOk(firstBatch)).toBe(true)
      if (!isOk(firstBatch)) return
      expect(firstBatch.value).toBe(2)
      expect(repository.items.map((e) => e.publicId)).toEqual([c.value.publicId])

      const secondBatch = await repository.deleteExpired(now, 2)
      if (!isOk(secondBatch)) throw new Error('setup')
      expect(secondBatch.value).toBe(1)
      expect(repository.items).toHaveLength(0)

      const emptyBatch = await repository.deleteExpired(now, 2)
      if (!isOk(emptyBatch)) throw new Error('setup')
      expect(emptyBatch.value).toBe(0)
    })

    it('retorna err quando a falha é injetada', async () => {
      repository.shouldFailOn.deleteExpired = true

      const result = await repository.deleteExpired(new Date(), 50)

      expect(isErr(result)).toBe(true)
    })
  })

  describe('deleteOlderThan', () => {
    it('remove no máximo batchSize eventos mais antigos que o corte, com contagem por status', async () => {
      const a = await repository.create(makeInput())
      const b = await repository.create(makeInput())
      const c = await repository.create(makeInput())
      const recent = await repository.create(makeInput())
      if (!isOk(a) || !isOk(b) || !isOk(c) || !isOk(recent)) throw new Error('setup')

      const old = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000)
      repository.items[0].occurredAt = old
      repository.items[1].occurredAt = new Date(old.getTime() + 1000)
      repository.items[2].occurredAt = new Date(old.getTime() + 2000)
      await repository.updateStatus(b.value.publicId, IOutboxEventStatus.SENDING)
      await repository.updateStatus(c.value.publicId, IOutboxEventStatus.FAILED)

      const cutoff = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000)

      const firstBatch = await repository.deleteOlderThan(cutoff, 2)
      expect(isOk(firstBatch)).toBe(true)
      if (!isOk(firstBatch)) return
      // Um lote por chamada, ordenado por occurredAt asc
      expect(firstBatch.value.deleted).toBe(2)
      expect(firstBatch.value.byStatus).toEqual({
        [IOutboxEventStatus.PENDING]: 1,
        [IOutboxEventStatus.SENDING]: 1,
      })

      const secondBatch = await repository.deleteOlderThan(cutoff, 2)
      if (!isOk(secondBatch)) throw new Error('setup')
      expect(secondBatch.value.deleted).toBe(1)
      expect(secondBatch.value.byStatus).toEqual({ [IOutboxEventStatus.FAILED]: 1 })

      // O evento recente sobrevive
      expect(repository.items.map((e) => e.publicId)).toEqual([recent.value.publicId])

      const emptyBatch = await repository.deleteOlderThan(cutoff, 2)
      if (!isOk(emptyBatch)) throw new Error('setup')
      expect(emptyBatch.value).toEqual({ deleted: 0, byStatus: {} })
    })

    it('retorna err quando a falha é injetada', async () => {
      repository.shouldFailOn.deleteOlderThan = true

      const result = await repository.deleteOlderThan(new Date(), 10)

      expect(isErr(result)).toBe(true)
    })
  })

  describe('deleteFailedOlderThan', () => {
    it('remove apenas eventos FAILED com occurredAt < corte, respeitando batchSize', async () => {
      const a = await repository.create(makeInput())
      const b = await repository.create(makeInput())
      const c = await repository.create(makeInput())
      const pendingOld = await repository.create(makeInput())
      const failedRecent = await repository.create(makeInput())
      if (!isOk(a) || !isOk(b) || !isOk(c) || !isOk(pendingOld) || !isOk(failedRecent)) throw new Error('setup')

      const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
      repository.items[0].occurredAt = old
      repository.items[1].occurredAt = new Date(old.getTime() + 1000)
      repository.items[2].occurredAt = new Date(old.getTime() + 2000)
      repository.items[3].occurredAt = old
      repository.items[4].occurredAt = new Date()

      await repository.updateStatus(a.value.publicId, IOutboxEventStatus.FAILED)
      await repository.updateStatus(b.value.publicId, IOutboxEventStatus.FAILED)
      await repository.updateStatus(c.value.publicId, IOutboxEventStatus.FAILED)
      await repository.updateStatus(failedRecent.value.publicId, IOutboxEventStatus.FAILED)
      repository.items[0].failedAt = old
      repository.items[1].failedAt = new Date(old.getTime() + 1000)
      repository.items[2].failedAt = new Date(old.getTime() + 2000)
      repository.items[4].failedAt = new Date()
      // pendingOld permanece PENDING

      const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)

      const firstBatch = await repository.deleteFailedOlderThan(cutoff, 2)
      expect(isOk(firstBatch)).toBe(true)
      if (!isOk(firstBatch)) return
      expect(firstBatch.value).toBe(2)

      const secondBatch = await repository.deleteFailedOlderThan(cutoff, 2)
      if (!isOk(secondBatch)) throw new Error('setup')
      expect(secondBatch.value).toBe(1)

      // pendingOld e failedRecent sobrevivem
      expect(repository.items.map((e) => e.publicId)).toEqual([pendingOld.value.publicId, failedRecent.value.publicId])

      const emptyBatch = await repository.deleteFailedOlderThan(cutoff, 2)
      if (!isOk(emptyBatch)) throw new Error('setup')
      expect(emptyBatch.value).toBe(0)
    })

    it('retorna err quando a falha é injetada', async () => {
      repository.shouldFailOn.deleteFailedOlderThan = true

      const result = await repository.deleteFailedOlderThan(new Date(), 10)

      expect(isErr(result)).toBe(true)
    })
  })

  describe('claim (Compare-And-Set otimista)', () => {
    it('reivindica evento PENDING com sucesso, incrementa attempts e seta sendingAt', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')
      const { publicId } = created.value

      const result = await repository.claim({
        publicId,
        fromStatus: IOutboxEventStatus.PENDING,
      })

      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(true)

      const claimed = repository.items.find((e) => e.publicId === publicId)
      expect(claimed?.status).toBe(IOutboxEventStatus.SENDING)
      expect(claimed?.attempts).toBe(1)
      expect(claimed?.sendingAt).toBeInstanceOf(Date)
    })

    it('retorna false e não incrementa attempts se outro worker já reivindicou (concorrência)', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')
      const { publicId } = created.value

      const firstClaim = await repository.claim({
        publicId,
        fromStatus: IOutboxEventStatus.PENDING,
      })
      const secondClaim = await repository.claim({
        publicId,
        fromStatus: IOutboxEventStatus.PENDING,
      })

      expect(isOk(firstClaim)).toBe(true)
      if (!isOk(firstClaim)) return
      expect(firstClaim.value).toBe(true)

      expect(isOk(secondClaim)).toBe(true)
      if (!isOk(secondClaim)) return
      expect(secondClaim.value).toBe(false)

      const claimed = repository.items.find((e) => e.publicId === publicId)
      expect(claimed?.attempts).toBe(1)
    })

    it('reivindica evento SENDING travado se sendingAt <= stuckBefore', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')
      const { publicId } = created.value

      await repository.claim({ publicId, fromStatus: IOutboxEventStatus.PENDING })
      const past = new Date(Date.now() - 30 * 60 * 1000)
      repository.items[0].sendingAt = past

      const cutoff = new Date(Date.now() - 15 * 60 * 1000)
      const claimStuck = await repository.claim({
        publicId,
        fromStatus: IOutboxEventStatus.SENDING,
        stuckBefore: cutoff,
      })

      expect(isOk(claimStuck)).toBe(true)
      if (!isOk(claimStuck)) return
      expect(claimStuck.value).toBe(true)
      expect(repository.items[0].attempts).toBe(2)
      expect(repository.items[0].sendingAt?.getTime()).toBeGreaterThan(cutoff.getTime())
    })

    it('recusa reivindicação de evento SENDING se sendingAt for mais recente que stuckBefore', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')
      const { publicId } = created.value

      await repository.claim({ publicId, fromStatus: IOutboxEventStatus.PENDING })
      repository.items[0].sendingAt = new Date()

      const cutoff = new Date(Date.now() - 15 * 60 * 1000)
      const claimStuck = await repository.claim({
        publicId,
        fromStatus: IOutboxEventStatus.SENDING,
        stuckBefore: cutoff,
      })

      expect(isOk(claimStuck)).toBe(true)
      if (!isOk(claimStuck)) return
      expect(claimStuck.value).toBe(false)
      expect(repository.items[0].attempts).toBe(1)
    })

    it('retorna false para publicId inexistente', async () => {
      const result = await repository.claim({
        publicId: 'inexistente',
        fromStatus: IOutboxEventStatus.PENDING,
      })

      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(false)
    })

    it('retorna err quando a falha é injetada', async () => {
      repository.shouldFailOn.claim = true

      const result = await repository.claim({
        publicId: 'qualquer',
        fromStatus: IOutboxEventStatus.PENDING,
      })

      expect(isErr(result)).toBe(true)
    })
  })

  describe('findFailed', () => {
    it('retorna apenas eventos FAILED respeitando o limite', async () => {
      const a = await repository.create(makeInput())
      const b = await repository.create(makeInput())
      const c = await repository.create(makeInput())
      if (!isOk(a) || !isOk(b) || !isOk(c)) throw new Error('setup')

      await repository.updateStatus(a.value.publicId, IOutboxEventStatus.FAILED)
      await repository.updateStatus(b.value.publicId, IOutboxEventStatus.FAILED)

      const result = await repository.findFailed(10)
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toHaveLength(2)
      expect(result.value.every((e) => e.status === IOutboxEventStatus.FAILED)).toBe(true)
    })

    it('retorna err quando a falha é injetada', async () => {
      repository.shouldFailOn.findFailed = true
      const result = await repository.findFailed(10)
      expect(isErr(result)).toBe(true)
    })
  })

  describe('retryFailed', () => {
    it('reseta evento FAILED para PENDING, zera attempts e limpa sendingAt', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')
      const { publicId } = created.value

      await repository.updateStatus(publicId, IOutboxEventStatus.FAILED)
      repository.items[0].attempts = 5
      repository.items[0].sendingAt = new Date()

      const result = await repository.retryFailed(publicId)
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(true)

      const updated = repository.items.find((e) => e.publicId === publicId)
      expect(updated?.status).toBe(IOutboxEventStatus.PENDING)
      expect(updated?.attempts).toBe(0)
      expect(updated?.sendingAt).toBeUndefined()
    })

    it('retorna false para evento que não está em status FAILED (ex: PENDING)', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')

      const result = await repository.retryFailed(created.value.publicId)
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(false)
    })

    it('retorna false para publicId inexistente', async () => {
      const result = await repository.retryFailed('nao-existe')
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value).toBe(false)
    })

    it('retorna err quando a falha é injetada', async () => {
      repository.shouldFailOn.retryFailed = true
      const result = await repository.retryFailed('qualquer')
      expect(isErr(result)).toBe(true)
    })

    it('incrementa dispatchVersion existente (ex: 3 -> 4) ao reabrir evento FAILED', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')
      await repository.updateStatus(created.value.publicId, IOutboxEventStatus.FAILED)
      repository.items[0].dispatchVersion = 3

      const result = await repository.retryFailed(created.value.publicId)
      expect(isOk(result) && result.value).toBe(true)
      expect(repository.items[0].dispatchVersion).toBe(4)
    })
  })

  describe('limites exatos, ordenação, cursores, CAS versionado e métricas de backlog', () => {
    it('findPending ordena por occurredAt asc e desempata por id asc mesmo quando items está invertido', async () => {
      const e1 = await repository.create(makeInput())
      const e2 = await repository.create(makeInput())
      const e3 = await repository.create(makeInput())
      if (!isOk(e1) || !isOk(e2) || !isOk(e3)) throw new Error('setup')

      const t1 = new Date('2026-01-01T10:00:00.000Z')
      const t2 = new Date('2026-01-02T10:00:00.000Z')
      e1.value.occurredAt = t2
      e2.value.occurredAt = t1
      e3.value.occurredAt = t1
      repository.items.reverse()

      const result = await repository.findPending(10)
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value.map((e) => e.publicId)).toEqual([e2.value.publicId, e3.value.publicId, e1.value.publicId])
    })

    it('findPendingDue respeita limites exatos de expiração (expiresAt > now), due (nextAttemptAt <= now), status, onlyExpiring e ordenação por id asc', async () => {
      const now = new Date('2026-12-30T12:00:00.000Z')
      const exactExpired = await repository.create(makeExpirableInput(now))
      const validExpiring = await repository.create(makeExpirableInput(new Date(now.getTime() + 1)))
      const dueAtBoundary = await repository.create(makeInput())
      const futureDue = await repository.create(makeInput())
      const sendingRow = await repository.create(makeInput())
      if (!isOk(exactExpired) || !isOk(validExpiring) || !isOk(dueAtBoundary) || !isOk(futureDue) || !isOk(sendingRow))
        throw new Error('setup')

      dueAtBoundary.value.nextAttemptAt = now
      futureDue.value.nextAttemptAt = new Date(now.getTime() + 1)
      sendingRow.value.status = IOutboxEventStatus.SENDING
      repository.items.reverse()

      const allDue = await repository.findPendingDue({ now, limit: 10 })
      expect(isOk(allDue)).toBe(true)
      if (!isOk(allDue)) return
      expect(allDue.value.map((e) => e.publicId)).toEqual([validExpiring.value.publicId, dueAtBoundary.value.publicId])

      const onlyExp = await repository.findPendingDue({ now, limit: 10, onlyExpiring: true })
      expect(isOk(onlyExp)).toBe(true)
      if (!isOk(onlyExp)) return
      expect(onlyExp.value.map((e) => e.publicId)).toEqual([validExpiring.value.publicId])
    })

    it('findStuck exclui não-SENDING e sendingAt undefined, inclui limite exato sendingAt === cutoff e ordena por sendingAt asc, id asc', async () => {
      const cutoff = new Date('2026-12-30T12:00:00.000Z')
      const earlier = new Date('2026-12-30T11:50:00.000Z')
      const tieA = await repository.create(makeInput())
      const tieB = await repository.create(makeInput())
      const atBoundary = await repository.create(makeInput())
      const pendingWithOldSending = await repository.create(makeInput())
      const sendingWithoutTimestamp = await repository.create(makeInput())
      if (
        !isOk(tieA) ||
        !isOk(tieB) ||
        !isOk(atBoundary) ||
        !isOk(pendingWithOldSending) ||
        !isOk(sendingWithoutTimestamp)
      )
        throw new Error('setup')

      tieA.value.status = IOutboxEventStatus.SENDING
      tieA.value.sendingAt = earlier
      tieB.value.status = IOutboxEventStatus.SENDING
      tieB.value.sendingAt = earlier
      atBoundary.value.status = IOutboxEventStatus.SENDING
      atBoundary.value.sendingAt = cutoff
      pendingWithOldSending.value.status = IOutboxEventStatus.PENDING
      pendingWithOldSending.value.sendingAt = earlier
      sendingWithoutTimestamp.value.status = IOutboxEventStatus.SENDING
      sendingWithoutTimestamp.value.sendingAt = undefined
      repository.items.reverse()

      const result = await repository.findStuck(cutoff, 10)
      expect(isOk(result)).toBe(true)
      if (!isOk(result)) return
      expect(result.value.map((e) => e.publicId)).toEqual([
        tieA.value.publicId,
        tieB.value.publicId,
        atBoundary.value.publicId,
      ])
    })

    it('findStuckCursor filtra status SENDING, afterId, onlyExpiring, ordena por id asc e respeita limit', async () => {
      const cutoff = new Date('2026-12-30T12:00:00.000Z')
      const oldSending = new Date('2026-12-30T11:50:00.000Z')
      const s1 = await repository.create(makeInput())
      const s2 = await repository.create(makeExpirableInput(new Date('2026-12-30T13:00:00.000Z')))
      const s3 = await repository.create(makeInput())
      const pending = await repository.create(makeInput())
      if (!isOk(s1) || !isOk(s2) || !isOk(s3) || !isOk(pending)) throw new Error('setup')

      for (const e of [s1.value, s2.value, s3.value]) {
        e.status = IOutboxEventStatus.SENDING
        e.sendingAt = oldSending
      }
      pending.value.sendingAt = oldSending
      repository.items.reverse()

      const page1 = await repository.findStuckCursor({ stuckBefore: cutoff, limit: 2 })
      expect(isOk(page1)).toBe(true)
      if (!isOk(page1)) return
      expect(page1.value.map((e) => e.publicId)).toEqual([s1.value.publicId, s2.value.publicId])

      const page2 = await repository.findStuckCursor({ stuckBefore: cutoff, limit: 10, afterId: s1.value.id })
      expect(isOk(page2)).toBe(true)
      if (!isOk(page2)) return
      expect(page2.value.map((e) => e.publicId)).toEqual([s2.value.publicId, s3.value.publicId])

      const onlyExp = await repository.findStuckCursor({ stuckBefore: cutoff, limit: 10, onlyExpiring: true })
      expect(isOk(onlyExp)).toBe(true)
      if (!isOk(onlyExp)) return
      expect(onlyExp.value.map((e) => e.publicId)).toEqual([s2.value.publicId])
    })

    it('findFailed ordena por occurredAt desc e respeita o limite', async () => {
      const f1 = await repository.create(makeInput())
      const f2 = await repository.create(makeInput())
      const f3 = await repository.create(makeInput())
      if (!isOk(f1) || !isOk(f2) || !isOk(f3)) throw new Error('setup')

      f1.value.occurredAt = new Date('2026-01-01T10:00:00.000Z')
      f2.value.occurredAt = new Date('2026-01-02T10:00:00.000Z')
      f3.value.occurredAt = new Date('2026-01-03T10:00:00.000Z')
      await repository.updateStatus(f1.value.publicId, IOutboxEventStatus.FAILED)
      await repository.updateStatus(f2.value.publicId, IOutboxEventStatus.FAILED)
      await repository.updateStatus(f3.value.publicId, IOutboxEventStatus.FAILED)

      const limited = await repository.findFailed(2)
      expect(isOk(limited)).toBe(true)
      if (!isOk(limited)) return
      expect(limited.value.map((e) => e.publicId)).toEqual([f3.value.publicId, f2.value.publicId])
    })

    it('findByPublicId e updatePendingRecipients selecionam exatamente o evento pelo publicId entre múltiplos itens', async () => {
      const first = await repository.create(makeInput())
      const second = await repository.create(makeInput())
      if (!isOk(first) || !isOk(second)) throw new Error('setup')

      const found = await repository.findByPublicId(second.value.publicId)
      expect(isOk(found) && found.value?.publicId).toBe(second.value.publicId)
      const missing = await repository.findByPublicId('desconhecido')
      expect(isOk(missing) && missing.value).toBeNull()

      const updated = await repository.updatePendingRecipients(second.value.publicId, ['only-second'])
      expect(isOk(updated)).toBe(true)
      expect(first.value.pendingRecipients).toEqual([])
      expect(second.value.pendingRecipients).toEqual(['only-second'])
    })

    it('claim respeita limites exatos de expiresAt, nextAttemptAt, allowFutureAttempt, sendingAt undefined, maxAttempts e now omitido', async () => {
      const now = new Date('2026-12-30T12:00:00.000Z')

      // 1) expiresAt === now -> expirado -> rejeita
      const expiredAtBoundary = await repository.create(makeExpirableInput(now))
      if (!isOk(expiredAtBoundary)) throw new Error('setup')
      const resExpired = await repository.claim({
        publicId: expiredAtBoundary.value.publicId,
        fromStatus: IOutboxEventStatus.PENDING,
        now,
      })
      expect(isOk(resExpired) && resExpired.value).toBe(false)

      // 2) nextAttemptAt === now -> elegível -> aceita
      const dueAtBoundary = await repository.create(makeInput())
      if (!isOk(dueAtBoundary)) throw new Error('setup')
      dueAtBoundary.value.nextAttemptAt = now
      const resDue = await repository.claim({
        publicId: dueAtBoundary.value.publicId,
        fromStatus: IOutboxEventStatus.PENDING,
        now,
      })
      expect(isOk(resDue) && resDue.value).toBe(true)

      // 3) allowFutureAttempt=true permite reivindicar PENDING com nextAttemptAt futuro
      const futureAllowed = await repository.create(makeInput())
      if (!isOk(futureAllowed)) throw new Error('setup')
      futureAllowed.value.nextAttemptAt = new Date(now.getTime() + 60_000)
      const resAllowed = await repository.claim({
        publicId: futureAllowed.value.publicId,
        fromStatus: IOutboxEventStatus.PENDING,
        now,
        allowFutureAttempt: true,
      })
      expect(isOk(resAllowed) && resAllowed.value).toBe(true)

      // 4) sem filter.now, PENDING com nextAttemptAt futuro pode ser reivindicado
      const futureNoNow = await repository.create(makeInput())
      if (!isOk(futureNoNow)) throw new Error('setup')
      futureNoNow.value.nextAttemptAt = new Date(now.getTime() + 60_000)
      const resNoNow = await repository.claim({
        publicId: futureNoNow.value.publicId,
        fromStatus: IOutboxEventStatus.PENDING,
      })
      expect(isOk(resNoNow) && resNoNow.value).toBe(true)

      // 5) fromStatus=SENDING com now e nextAttemptAt futuro ignora checagem de pending due
      const sendingFutureNext = await repository.create(makeInput())
      if (!isOk(sendingFutureNext)) throw new Error('setup')
      sendingFutureNext.value.status = IOutboxEventStatus.SENDING
      sendingFutureNext.value.sendingAt = new Date(now.getTime() - 60_000)
      sendingFutureNext.value.nextAttemptAt = new Date(now.getTime() + 60_000)
      const resSending = await repository.claim({
        publicId: sendingFutureNext.value.publicId,
        fromStatus: IOutboxEventStatus.SENDING,
        stuckBefore: now,
        now,
      })
      expect(isOk(resSending) && resSending.value).toBe(true)

      // 6) SENDING com sendingAt undefined e stuckBefore definido -> rejeita sem lançar
      const sendingNoTs = await repository.create(makeInput())
      if (!isOk(sendingNoTs)) throw new Error('setup')
      sendingNoTs.value.status = IOutboxEventStatus.SENDING
      sendingNoTs.value.sendingAt = undefined
      const resNoTs = await repository.claim({
        publicId: sendingNoTs.value.publicId,
        fromStatus: IOutboxEventStatus.SENDING,
        stuckBefore: now,
      })
      expect(isOk(resNoTs) && resNoTs.value).toBe(false)

      // 7) attempts === maxAttempts -> rejeita; attempts < maxAttempts -> aceita
      const exhausted = await repository.create(makeInput())
      if (!isOk(exhausted)) throw new Error('setup')
      exhausted.value.attempts = 5
      const resExhausted = await repository.claim({
        publicId: exhausted.value.publicId,
        fromStatus: IOutboxEventStatus.PENDING,
        maxAttempts: 5,
        now,
      })
      expect(isOk(resExhausted) && resExhausted.value).toBe(false)

      exhausted.value.attempts = 4
      const resUnderMax = await repository.claim({
        publicId: exhausted.value.publicId,
        fromStatus: IOutboxEventStatus.PENDING,
        maxAttempts: 5,
        now,
      })
      expect(isOk(resUnderMax) && resUnderMax.value).toBe(true)
    })

    it('revertSendingToPending preserva opcionais omitidos, valida status/publicId e decrementa attempts com floor em 0', async () => {
      const other = await repository.create(makeInput())
      const target = await repository.create(makeInput())
      if (!isOk(other) || !isOk(target)) throw new Error('setup')

      // other fica em PENDING com dispatchVersion 1 para validar filtro por publicId + status SENDING
      other.value.dispatchVersion = 1
      target.value.status = IOutboxEventStatus.SENDING
      target.value.dispatchVersion = 1
      target.value.attempts = 2
      target.value.lastErrorCode = 'KEEP_ERROR'
      target.value.pendingRecipients = ['keep-pending']
      target.value.permanentRecipientKeys = ['keep-perm']

      const wrongStatus = await repository.revertSendingToPending({
        publicId: other.value.publicId,
        expectedVersion: 1,
        nextAttemptAt: null,
      })
      expect(isOk(wrongStatus) && wrongStatus.value).toBe(false)

      // Sem opcionais e sem decrementAttempt -> preserva attempts, lastErrorCode e listas
      const preserved = await repository.revertSendingToPending({
        publicId: target.value.publicId,
        expectedVersion: 1,
        nextAttemptAt: null,
      })
      expect(isOk(preserved) && preserved.value).toBe(true)
      expect(target.value.attempts).toBe(2)
      expect(target.value.lastErrorCode).toBe('KEEP_ERROR')
      expect(target.value.pendingRecipients).toEqual(['keep-pending'])
      expect(target.value.permanentRecipientKeys).toEqual(['keep-perm'])

      // Com decrementAttempt=true em attempts=2 -> vira 1 (não 0 via Math.min)
      target.value.status = IOutboxEventStatus.SENDING
      const decToOne = await repository.revertSendingToPending({
        publicId: target.value.publicId,
        expectedVersion: 1,
        nextAttemptAt: null,
        decrementAttempt: true,
        pendingRecipients: ['new-pending'],
        permanentRecipientKeys: ['new-perm'],
      })
      expect(isOk(decToOne) && decToOne.value).toBe(true)
      expect(target.value.attempts).toBe(1)
      expect(target.value.pendingRecipients).toEqual(['new-pending'])
      expect(target.value.permanentRecipientKeys).toEqual(['new-perm'])

      // Com decrementAttempt=true em attempts=0 -> floor em 0
      target.value.status = IOutboxEventStatus.SENDING
      target.value.attempts = 0
      await repository.revertSendingToPending({
        publicId: target.value.publicId,
        expectedVersion: 1,
        nextAttemptAt: null,
        decrementAttempt: true,
      })
      expect(target.value.attempts).toBe(0)
    })

    it('markTerminalFailed retorna ok(true) no sucesso e preserva listas quando opcionais são omitidos', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')
      created.value.pendingRecipients = ['u1']
      created.value.permanentRecipientKeys = ['p1']

      const res = await repository.markTerminalFailed({
        publicId: created.value.publicId,
        lastErrorCode: 'PROVIDER_PERMANENT',
      })
      expect(isOk(res) && res.value).toBe(true)
      expect(created.value.status).toBe(IOutboxEventStatus.FAILED)
      expect(created.value.pendingRecipients).toEqual(['u1'])
      expect(created.value.permanentRecipientKeys).toEqual(['p1'])
    })

    it('updateRecipientProgress atualiza destinatários sob CAS versionado em SENDING e preserva permanentRecipientKeys quando omitido', async () => {
      const other = await repository.create(makeInput())
      const target = await repository.create(makeInput())
      if (!isOk(other) || !isOk(target)) throw new Error('setup')

      other.value.status = IOutboxEventStatus.SENDING
      other.value.dispatchVersion = 1
      target.value.status = IOutboxEventStatus.SENDING
      target.value.dispatchVersion = 1

      // Atualiza ambos os campos
      const res1 = await repository.updateRecipientProgress({
        publicId: target.value.publicId,
        expectedVersion: 1,
        pendingRecipients: ['staff'],
        permanentRecipientKeys: ['user'],
      })
      expect(isOk(res1) && res1.value).toBe(true)
      expect(target.value.pendingRecipients).toEqual(['staff'])
      expect(target.value.permanentRecipientKeys).toEqual(['user'])
      expect(other.value.pendingRecipients).toEqual([])

      // Sem permanentRecipientKeys -> preserva valor anterior
      const res2 = await repository.updateRecipientProgress({
        publicId: target.value.publicId,
        expectedVersion: 1,
        pendingRecipients: [],
      })
      expect(isOk(res2) && res2.value).toBe(true)
      expect(target.value.pendingRecipients).toEqual([])
      expect(target.value.permanentRecipientKeys).toEqual(['user'])

      // Versão incorreta ou status diferente de SENDING -> retorna ok(false)
      const stale = await repository.updateRecipientProgress({
        publicId: target.value.publicId,
        expectedVersion: 2,
        pendingRecipients: ['x'],
      })
      expect(isOk(stale) && stale.value).toBe(false)

      target.value.status = IOutboxEventStatus.PENDING
      const wrongStatus = await repository.updateRecipientProgress({
        publicId: target.value.publicId,
        expectedVersion: 1,
        pendingRecipients: ['x'],
      })
      expect(isOk(wrongStatus) && wrongStatus.value).toBe(false)
    })

    it('delete e deleteByVersion removem apenas o evento alvo preservando os demais', async () => {
      const keep = await repository.create(makeInput())
      const delDirect = await repository.create(makeInput())
      const delCas = await repository.create(makeInput())
      if (!isOk(keep) || !isOk(delDirect) || !isOk(delCas)) throw new Error('setup')

      delCas.value.status = IOutboxEventStatus.SENDING
      delCas.value.dispatchVersion = 2

      expect(isOk(await repository.delete(delDirect.value.publicId))).toBe(true)
      expect(repository.items.map((e) => e.publicId)).toEqual([keep.value.publicId, delCas.value.publicId])

      const casRes = await repository.deleteByVersion(delCas.value.publicId, 2)
      expect(isOk(casRes) && casRes.value).toBe(true)
      expect(repository.items.map((e) => e.publicId)).toEqual([keep.value.publicId])
    })

    it('updateStatus grava failedAt apenas ao entrar em FAILED e preserva failedAt já definido', async () => {
      const created = await repository.create(makeInput())
      if (!isOk(created)) throw new Error('setup')
      const { publicId } = created.value

      await repository.updateStatus(publicId, IOutboxEventStatus.PENDING)
      expect(created.value.failedAt).toBeUndefined()

      await repository.updateStatus(publicId, IOutboxEventStatus.FAILED)
      expect(created.value.failedAt).toBeInstanceOf(Date)

      const originalFailedAt = new Date('2025-01-01T00:00:00.000Z')
      created.value.failedAt = originalFailedAt
      await repository.updateStatus(publicId, IOutboxEventStatus.FAILED)
      expect(created.value.failedAt).toBe(originalFailedAt)
    })

    it('deleteExpired ordena por expiresAt asc e desempata por id asc mesmo quando items está invertido', async () => {
      const now = new Date('2026-12-30T12:00:00.000Z')
      const t1 = new Date('2026-12-30T11:00:00.000Z')
      const t2 = new Date('2026-12-30T11:30:00.000Z')

      const e1 = await repository.create(makeExpirableInput(t1))
      const e2 = await repository.create(makeExpirableInput(t1))
      const e3 = await repository.create(makeExpirableInput(t2))
      if (!isOk(e1) || !isOk(e2) || !isOk(e3)) throw new Error('setup')
      repository.items.reverse()

      const b1 = await repository.deleteExpired(now, 1)
      expect(isOk(b1) && b1.value).toBe(1)
      expect(repository.items.map((e) => e.publicId).sort()).toEqual([e2.value.publicId, e3.value.publicId].sort())

      const b2 = await repository.deleteExpired(now, 1)
      expect(isOk(b2) && b2.value).toBe(1)
      expect(repository.items.map((e) => e.publicId)).toEqual([e3.value.publicId])
    })

    it('deleteOlderThan exclui limite exato occurredAt === cutoff e ordena por occurredAt asc', async () => {
      const cutoff = new Date('2026-12-16T00:00:00.000Z')
      const older = await repository.create(makeInput())
      const oldest = await repository.create(makeInput())
      const exactBoundary = await repository.create(makeInput())
      if (!isOk(older) || !isOk(oldest) || !isOk(exactBoundary)) throw new Error('setup')

      older.value.occurredAt = new Date('2026-12-15T10:00:00.000Z')
      oldest.value.occurredAt = new Date('2026-12-14T10:00:00.000Z')
      exactBoundary.value.occurredAt = cutoff

      const first = await repository.deleteOlderThan(cutoff, 1)
      expect(isOk(first) && first.value).toEqual({ deleted: 1, byStatus: { [IOutboxEventStatus.PENDING]: 1 } })
      expect(repository.items.map((e) => e.publicId)).toEqual([older.value.publicId, exactBoundary.value.publicId])

      const second = await repository.deleteOlderThan(cutoff, 10)
      expect(isOk(second) && second.value).toEqual({ deleted: 1, byStatus: { [IOutboxEventStatus.PENDING]: 1 } })
      expect(repository.items.map((e) => e.publicId)).toEqual([exactBoundary.value.publicId])
    })

    it('deleteFailedOlderThan inclui limite exato failedAt === cutoff e ordena por failedAt asc, id asc', async () => {
      const cutoff = new Date('2026-12-23T00:00:00.000Z')
      const earlier = new Date('2026-12-20T00:00:00.000Z')

      const tieA = await repository.create(makeInput())
      const tieB = await repository.create(makeInput())
      const atBoundary = await repository.create(makeInput())
      if (!isOk(tieA) || !isOk(tieB) || !isOk(atBoundary)) throw new Error('setup')

      for (const e of [tieA.value, tieB.value, atBoundary.value]) {
        e.status = IOutboxEventStatus.FAILED
      }
      tieA.value.failedAt = earlier
      tieB.value.failedAt = earlier
      atBoundary.value.failedAt = cutoff
      repository.items.reverse()

      const b1 = await repository.deleteFailedOlderThan(cutoff, 1)
      expect(isOk(b1) && b1.value).toBe(1)
      expect(repository.items.map((e) => e.publicId).sort()).toEqual(
        [tieB.value.publicId, atBoundary.value.publicId].sort(),
      )

      const b2 = await repository.deleteFailedOlderThan(cutoff, 1)
      expect(isOk(b2) && b2.value).toBe(1)
      expect(repository.items.map((e) => e.publicId)).toEqual([atBoundary.value.publicId])

      const b3 = await repository.deleteFailedOlderThan(cutoff, 1)
      expect(isOk(b3) && b3.value).toBe(1)
      expect(repository.items).toHaveLength(0)
    })

    it('countValidOlderThan conta apenas PENDING e SENDING estritamente mais antigos que cutoff', async () => {
      const cutoff = new Date('2026-12-16T00:00:00.000Z')
      const oldTime = new Date('2026-12-15T00:00:00.000Z')
      const recentTime = new Date('2026-12-17T00:00:00.000Z')

      const oldP1 = await repository.create(makeInput())
      const oldP2 = await repository.create(makeInput())
      const oldS = await repository.create(makeInput())
      const oldF = await repository.create(makeInput())
      const exactP = await repository.create(makeInput())
      const recentP = await repository.create(makeInput())
      const recentS = await repository.create(makeInput())
      if (
        !isOk(oldP1) ||
        !isOk(oldP2) ||
        !isOk(oldS) ||
        !isOk(oldF) ||
        !isOk(exactP) ||
        !isOk(recentP) ||
        !isOk(recentS)
      )
        throw new Error('setup')

      oldP1.value.occurredAt = oldTime
      oldP2.value.occurredAt = oldTime
      oldS.value.occurredAt = oldTime
      oldS.value.status = IOutboxEventStatus.SENDING
      oldF.value.occurredAt = oldTime
      oldF.value.status = IOutboxEventStatus.FAILED
      exactP.value.occurredAt = cutoff
      recentP.value.occurredAt = recentTime
      recentS.value.occurredAt = recentTime
      recentS.value.status = IOutboxEventStatus.SENDING

      const counts = await repository.countValidOlderThan(cutoff)
      expect(isOk(counts) && counts.value).toEqual({ pending: 2, sending: 1 })
    })

    it('getBacklogMetrics calcula oldestPendingOccurredAt, oldestDueAt e stuckSendingCount respeitando expiração, backoff e fronteira exata', async () => {
      const now = new Date('2026-12-30T12:00:00.000Z')
      const stuckThresholdMs = 300_000

      // Repositório vazio -> nulos e zero
      const empty = await repository.getBacklogMetrics(now, stuckThresholdMs)
      expect(isOk(empty) && empty.value).toEqual({
        oldestPendingOccurredAt: null,
        oldestDueAt: null,
        stuckSendingCount: 0,
      })

      // 1) PENDING expirado (muito antigo) -> deve ser ignorado
      const expiredPending = await repository.create(makeExpirableInput(now))
      // 2) PENDING válido mais recente primeiro (força comparação no reduce)
      const newerPending = await repository.create(makeInput())
      // 3) PENDING válido em backoff futuro (mais antigo em occurredAt, mas NÃO due)
      const oldestFutureBackoff = await repository.create(makeInput())
      // 4) PENDING due com nextAttemptAt > occurredAt mais recente
      const dueNewer = await repository.create(makeInput())
      // 5) PENDING due com nextAttemptAt > occurredAt mais antigo (após dueNewer)
      const dueOlder = await repository.create(makeInput())
      // 6) SENDING travado na fronteira exata (now - stuckThresholdMs)
      const stuckBoundary = await repository.create(makeInput())
      // 7) SENDING 1ms mais recente que a fronteira -> NÃO travado
      const notStuck = await repository.create(makeInput())
      // 8) SENDING sem sendingAt -> NÃO travado
      const sendingNoTs = await repository.create(makeInput())
      // 9) SENDING travado mas expirado -> NÃO conta
      const stuckExpired = await repository.create(makeExpirableInput(now))
      // 10) PENDING com sendingAt antigo -> NÃO conta em stuckSendingCount
      const pendingOldSending = await repository.create(makeInput())
      // 11) FAILED antigo -> NÃO entra em nenhuma métrica
      const failedOld = await repository.create(makeInput())

      if (
        !isOk(expiredPending) ||
        !isOk(newerPending) ||
        !isOk(oldestFutureBackoff) ||
        !isOk(dueNewer) ||
        !isOk(dueOlder) ||
        !isOk(stuckBoundary) ||
        !isOk(notStuck) ||
        !isOk(sendingNoTs) ||
        !isOk(stuckExpired) ||
        !isOk(pendingOldSending) ||
        !isOk(failedOld)
      )
        throw new Error('setup')

      expiredPending.value.occurredAt = new Date('2026-12-30T10:00:00.000Z')
      newerPending.value.occurredAt = new Date('2026-12-30T11:59:00.000Z')
      oldestFutureBackoff.value.occurredAt = new Date('2026-12-30T11:40:00.000Z')
      oldestFutureBackoff.value.nextAttemptAt = new Date('2026-12-30T12:10:00.000Z')

      dueNewer.value.occurredAt = new Date('2026-12-30T11:50:00.000Z')
      dueNewer.value.nextAttemptAt = new Date('2026-12-30T11:58:00.000Z')

      dueOlder.value.occurredAt = new Date('2026-12-30T11:51:00.000Z')
      dueOlder.value.nextAttemptAt = new Date('2026-12-30T11:55:00.000Z')

      stuckBoundary.value.status = IOutboxEventStatus.SENDING
      stuckBoundary.value.sendingAt = new Date(now.getTime() - stuckThresholdMs)

      notStuck.value.status = IOutboxEventStatus.SENDING
      notStuck.value.sendingAt = new Date(now.getTime() - stuckThresholdMs + 1)

      sendingNoTs.value.status = IOutboxEventStatus.SENDING
      sendingNoTs.value.sendingAt = undefined

      stuckExpired.value.status = IOutboxEventStatus.SENDING
      stuckExpired.value.sendingAt = new Date('2026-12-30T11:00:00.000Z')

      pendingOldSending.value.occurredAt = new Date('2026-12-30T11:59:30.000Z')
      pendingOldSending.value.sendingAt = new Date('2026-12-30T11:00:00.000Z')

      failedOld.value.status = IOutboxEventStatus.FAILED
      failedOld.value.occurredAt = new Date('2026-12-30T09:00:00.000Z')
      failedOld.value.sendingAt = new Date('2026-12-30T09:00:00.000Z')

      const metrics = await repository.getBacklogMetrics(now, stuckThresholdMs)
      expect(isOk(metrics) && metrics.value).toEqual({
        oldestPendingOccurredAt: oldestFutureBackoff.value.occurredAt,
        oldestDueAt: dueOlder.value.nextAttemptAt,
        stuckSendingCount: 1,
      })
    })
  })

  describe('injeção de falhas e contrato de erro (code e message exatos)', () => {
    it('retorna InMemoryOutboxError com code e message exatos para cada ponto de falha', async () => {
      const now = new Date('2026-12-30T12:00:00.000Z')
      const cases: Array<{
        setup: () => void
        run: () => Promise<Result<unknown, AppError>>
        expectedMessage: string
      }> = [
        {
          setup: () => {
            repository.shouldFailOn.create = true
          },
          run: () => repository.create(makeInput()),
          expectedMessage: 'Falha injetada em create',
        },
        {
          setup: () => {
            repository.shouldFailOn.findPending = true
          },
          run: () => repository.findPending(10),
          expectedMessage: 'Falha injetada em findPending',
        },
        {
          setup: () => {
            repository.shouldFailOn.findPending = true
          },
          run: () => repository.findPendingDue({ now, limit: 10 }),
          expectedMessage: 'Falha injetada em findPending',
        },
        {
          setup: () => {
            repository.shouldFailOn.findStuck = true
          },
          run: () => repository.findStuck(now, 10),
          expectedMessage: 'Falha injetada em findStuck',
        },
        {
          setup: () => {
            repository.shouldFailOn.findStuck = true
          },
          run: () => repository.findStuckCursor({ stuckBefore: now, limit: 10 }),
          expectedMessage: 'Falha injetada em findStuck',
        },
        {
          setup: () => {
            repository.shouldFailOn.findFailed = true
          },
          run: () => repository.findFailed(10),
          expectedMessage: 'Falha injetada em findFailed',
        },
        {
          setup: () => {
            repository.shouldFailOn.retryFailed = true
          },
          run: () => repository.retryFailed('id'),
          expectedMessage: 'Falha injetada em retryFailed',
        },
        {
          setup: () => {
            repository.shouldFailOn.findByPublicId = true
          },
          run: () => repository.findByPublicId('id'),
          expectedMessage: 'Falha injetada em findByPublicId',
        },
        {
          setup: () => {
            repository.shouldFailOn.claim = true
          },
          run: () => repository.claim({ publicId: 'id', fromStatus: IOutboxEventStatus.PENDING }),
          expectedMessage: 'Falha injetada em claim',
        },
        {
          setup: () => {
            repository.shouldFailOn.revertSendingToPending = true
          },
          run: () => repository.revertSendingToPending({ publicId: 'id', expectedVersion: 1, nextAttemptAt: null }),
          expectedMessage: 'Falha injetada em revertSendingToPending',
        },
        {
          setup: () => {
            repository.shouldFailOn.updateStatus = true
          },
          run: () => repository.revertSendingToPending({ publicId: 'id', expectedVersion: 1, nextAttemptAt: null }),
          expectedMessage: 'Falha injetada em revertSendingToPending',
        },
        {
          setup: () => {
            repository.shouldFailOn.markTerminalFailed = true
          },
          run: () => repository.markTerminalFailed({ publicId: 'id', lastErrorCode: 'X' }),
          expectedMessage: 'Falha injetada em markTerminalFailed',
        },
        {
          setup: () => {
            repository.shouldFailOn.updateStatus = true
          },
          run: () => repository.markTerminalFailed({ publicId: 'id', lastErrorCode: 'X' }),
          expectedMessage: 'Falha injetada em markTerminalFailed',
        },
        {
          setup: () => {
            repository.shouldFailOn.deleteByVersion = true
          },
          run: () => repository.deleteByVersion('id', 1),
          expectedMessage: 'Falha injetada em deleteByVersion',
        },
        {
          setup: () => {
            repository.shouldFailOn.updateRecipientProgress = true
          },
          run: () =>
            repository.updateRecipientProgress({ publicId: 'id', expectedVersion: 1, pendingRecipients: ['u'] }),
          expectedMessage: 'Falha injetada em updateRecipientProgress',
        },
        {
          setup: () => {
            repository.shouldFailOn.updateStatus = true
          },
          run: () => repository.updateStatus('id', IOutboxEventStatus.PENDING),
          expectedMessage: 'Falha injetada em updateStatus',
        },
        {
          setup: () => {
            repository.shouldFailOn.updatePendingRecipients = true
          },
          run: () => repository.updatePendingRecipients('id', ['a@test.com']),
          expectedMessage: 'Falha injetada em updatePendingRecipients',
        },
        {
          setup: () => {
            repository.shouldFailOn.delete = true
          },
          run: () => repository.delete('id'),
          expectedMessage: 'Falha injetada em delete',
        },
        {
          setup: () => {
            repository.shouldFailOn.deleteExpired = true
          },
          run: () => repository.deleteExpired(now, 10),
          expectedMessage: 'Falha injetada em deleteExpired',
        },
        {
          setup: () => {
            repository.shouldFailOn.deleteOlderThan = true
          },
          run: () => repository.deleteOlderThan(now, 10),
          expectedMessage: 'Falha injetada em deleteOlderThan',
        },
        {
          setup: () => {
            repository.shouldFailOn.deleteFailedOlderThan = true
          },
          run: () => repository.deleteFailedOlderThan(now, 10),
          expectedMessage: 'Falha injetada em deleteFailedOlderThan',
        },
      ]

      for (const testCase of cases) {
        repository.shouldFailOn = {}
        testCase.setup()
        const result = await testCase.run()
        expect(isErr(result)).toBe(true)
        if (isErr(result)) {
          expect(result.error.body.code).toBe('IN_MEMORY_OUTBOX_ERROR')
          expect(result.error.body.message).toBe(testCase.expectedMessage)
          expect(result.error.message).toBe(testCase.expectedMessage)
        }
      }
    })

    it('retorna mensagens específicas para eventos não encontrados em updateStatus e updatePendingRecipients', async () => {
      const r1 = await repository.updateStatus('inexistente', IOutboxEventStatus.SENDING)
      expect(isErr(r1)).toBe(true)
      if (isErr(r1)) {
        expect(r1.error.body.code).toBe('IN_MEMORY_OUTBOX_ERROR')
        expect(r1.error.body.message).toBe('Evento não encontrado para atualização de status')
      }

      const r2 = await repository.updatePendingRecipients('inexistente', ['a@b.com'])
      expect(isErr(r2)).toBe(true)
      if (isErr(r2)) {
        expect(r2.error.body.code).toBe('IN_MEMORY_OUTBOX_ERROR')
        expect(r2.error.body.message).toBe('Evento não encontrado para atualização de destinatários pendentes')
      }
    })
  })
})
