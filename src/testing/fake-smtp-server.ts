import { createServer, type AddressInfo, type Socket } from 'node:net'

const END_OF_MESSAGE = '\r\n.\r\n'

/** The least SMTP a client needs. `hold()` keeps every message unanswered until `release()`. */
export async function startFakeSmtpServer() {
  const accepted: string[] = []
  const held: (() => void)[] = []
  const sockets = new Set<Socket>()
  let holding = false

  function answerMessage(socket: Socket, message: string) {
    const accept = () => {
      if (socket.destroyed) return
      accepted.push(/^To: (.*)$/im.exec(message)?.[1] ?? '')
      socket.write('250 queued\r\n')
    }
    if (holding) held.push(accept)
    else accept()
  }

  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.write('220 fake\r\n')

    let buffer = ''
    let inMessage = false
    socket.on('data', (chunk) => {
      buffer += chunk.toString()
      const end = inMessage ? END_OF_MESSAGE : '\r\n'
      for (let at = buffer.indexOf(end); at !== -1; at = buffer.indexOf(inMessage ? END_OF_MESSAGE : '\r\n')) {
        const text = buffer.slice(0, at)
        buffer = buffer.slice(at + (inMessage ? END_OF_MESSAGE.length : 2))
        if (inMessage) {
          inMessage = false
          answerMessage(socket, text)
        } else {
          inMessage = /^DATA/i.test(text)
          socket.write(inMessage ? '354 go on\r\n' : '250 ok\r\n')
        }
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  return {
    port: (server.address() as AddressInfo).port,
    /** The address of each message accepted, in order. */
    accepted,
    /** Messages received and not answered yet. */
    held,
    hold: () => {
      holding = true
    },
    release: () => {
      holding = false
      for (const accept of held.splice(0)) accept()
    },
    /** Stops holding, and forgets what was held: its sender died and will never read the answer. */
    dropHeld: () => {
      holding = false
      held.length = 0
    },
    stop: () => {
      for (const socket of sockets) socket.destroy()
      server.close()
    },
  }
}
