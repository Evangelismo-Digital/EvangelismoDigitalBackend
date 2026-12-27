import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export type Answer = { status?: number; body: string } | 'hang' | 'reset'
type Handler = (path: string, body: string) => Answer

/** An HTTP server whose every answer is decided by `handler`, raw: it may also be garbage, or no answer. */
export async function startFakeHttpServer(handler: Handler) {
  const requests: string[] = []

  function reply(request: IncomingMessage, response: ServerResponse, body: string) {
    const path = request.url ?? ''
    requests.push(path)
    const answer = handler(path, body)
    if (answer === 'hang') return
    if (answer === 'reset') {
      request.socket.destroy()
      return
    }
    response.writeHead(answer.status ?? 200, { 'Content-Type': 'application/json' })
    response.end(answer.body)
  }

  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => (body += chunk.toString()))
    request.on('end', () => {
      reply(request, response, body)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    stop: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}
