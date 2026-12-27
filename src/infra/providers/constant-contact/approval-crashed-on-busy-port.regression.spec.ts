/**
 * Regression — `npm run ctct:auth` crashed with a stack trace when its port was busy.
 *
 * What broke: the callback listener had no `error` handler. With another program on
 * the redirect address's port, Node threw EADDRINUSE outside any promise: the process
 * died without printing the approval link, or a word about what to change.
 *
 * Defect: CTCT-SIGNUP-10 (caught during the live test, 2026-12-26).
 */
import { createServer, Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { awaitAuthorizationCode } from './oauth-bootstrap'

const other = createServer()
const occupyAPort = () =>
  new Promise<number>((resolve) => {
    other.listen(0, '127.0.0.1', () => {
      resolve((other.address() as AddressInfo).port)
    })
  })

const listenOn = (port: number) =>
  awaitAuthorizationCode({ redirectUri: `http://127.0.0.1:${port}/callback`, state: 'st', timeoutMs: 60_000 })

describe('waiting for the approval on a busy port', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    other.close()
  })

  it('says the port is in use, and stops waiting', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const pending = listenOn(await occupyAPort())

    expect(await pending.port).toBe(0)
    expect(await pending.code).toEqual({ success: false, error: 'port_in_use' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not blame another program for any other failure', async () => {
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' })
    vi.spyOn(Server.prototype, 'listen').mockImplementationOnce(function (this: Server) {
      queueMicrotask(() => this.emit('error', denied))
      return this
    })

    expect(await listenOn(8080).code).toEqual({ success: false, error: 'listen_failed' })
  })

  // Counterweight: a free port must still be listened on.
  it('still listens once the port is free', async () => {
    const port = await occupyAPort()
    await new Promise((resolve) => other.close(resolve))
    const pending = listenOn(port)

    expect(await pending.port).toBe(port)
    await fetch(`http://127.0.0.1:${port}/callback?code=c&state=st`)
    expect(await pending.code).toEqual({ success: true, value: 'c' })
  })
})
