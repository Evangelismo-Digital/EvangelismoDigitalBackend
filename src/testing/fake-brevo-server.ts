import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'

interface BrevoPayload {
  to?: Array<{ email?: string }> | string
}

function readJsonBody(req: IncomingMessage): Promise<BrevoPayload> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as BrevoPayload)
      } catch {
        resolve({})
      }
    })
  })
}

/** The least Brevo REST `/v3/smtp/email` a worker needs. `hold()` keeps responses pending until `release()`. */
export async function startFakeBrevoServer() {
  const accepted: string[] = []
  const held: (() => void)[] = []
  const sockets = new Set<Socket>()
  let holding = false

  function answerRequest(res: ServerResponse, payload: BrevoPayload) {
    const accept = () => {
      if (res.writableEnded || res.destroyed) return
      const recipient = typeof payload.to === 'string' ? payload.to : (payload.to?.[0]?.email ?? '')
      accepted.push(recipient)
      res.writeHead(201, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ messageId: `<fake-brevo-${accepted.length}@smtp-relay.mailin.fr>` }))
    }
    if (holding) held.push(accept)
    else accept()
  }

  const server = createServer((req, res) => {
    void readJsonBody(req).then((payload) => answerRequest(res, payload))
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  return {
    port: (server.address() as AddressInfo).port,
    /** The recipient address of each message accepted, in order. */
    accepted,
    /** Requests received and not answered yet. */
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
