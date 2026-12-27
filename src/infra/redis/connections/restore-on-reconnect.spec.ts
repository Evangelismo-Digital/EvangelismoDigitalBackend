import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { logger } from '@infra/logger'
import { restoreOnReconnect } from './restore-on-reconnect'

const redis = () => new EventEmitter() as EventEmitter & Parameters<typeof restoreOnReconnect>[0]

describe('restoreOnReconnect', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('restores on every reconnection, and not before', () => {
    const connection = redis()
    const restore = vi.fn(async () => {})
    restoreOnReconnect(connection, restore)
    connection.emit('connect')
    expect(restore).not.toHaveBeenCalled()

    connection.emit('ready')
    connection.emit('ready')

    expect(restore).toHaveBeenCalledTimes(2)
  })

  it('reports a failure instead of crashing the worker', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined)
    const connection = redis()
    const failure = new Error('Redis went away again')
    restoreOnReconnect(connection, async () => Promise.reject(failure))

    connection.emit('ready')

    await vi.waitFor(() => {
      expect(error).toHaveBeenCalledExactlyOnceWith(
        { err: failure },
        'Falha ao restaurar agendamentos e limites após a reconexão com o Redis',
      )
    })
  })
})
