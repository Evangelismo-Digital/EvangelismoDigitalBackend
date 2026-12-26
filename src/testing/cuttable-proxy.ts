import { connect, createServer, type AddressInfo, type Socket } from 'node:net'

/**
 * A TCP proxy in front of a real service, as seen from its client: `cut()` is a
 * service that went away; `freeze()` one that still accepts and never answers.
 */
export async function startCuttableProxy(target: { host: string; port: number }) {
  const sockets = new Set<Socket>()
  let isCut = false
  let isFrozen = false

  const track = (socket: Socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
  }
  const server = createServer((client) => {
    if (isCut) {
      client.destroy()
      return
    }
    const upstream = connect(target)
    track(client)
    track(upstream)
    client.pipe(upstream)
    upstream.on('data', (chunk) => {
      if (!isFrozen) client.write(chunk)
    })
    client.on('close', () => upstream.destroy())
    upstream.on('close', () => client.destroy())
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  const dropAll = () => {
    for (const socket of sockets) socket.destroy()
  }
  const cut = () => {
    isCut = true
    dropAll()
  }
  return {
    port: (server.address() as AddressInfo).port,
    cut,
    freeze: () => {
      isFrozen = true
    },
    /** Works again. Connections that lost an answer are dropped, as a restarted service would. */
    restore: () => {
      if (isFrozen) dropAll()
      isFrozen = false
      isCut = false
    },
    stop: () => {
      cut()
      server.close()
    },
  }
}
