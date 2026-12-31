import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import worker, {
  FORWARDED_HEADER,
  NOTIFY_SECRET_HEADER,
  type EmailWorkerEnv,
  type InboundEmailMessage,
  type SendEmailPayload,
} from './index.ts'

interface ForwardCall {
  to: string
  headers?: Headers
}

function createFakeMessage(overrides: Partial<InboundEmailMessage> = {}) {
  const forwards: ForwardCall[] = []
  const rejected: string[] = []

  const message: InboundEmailMessage = {
    from: 'bounces@brevo.com',
    to: 'equipe@apologetia.com.br',
    headers: new Headers({ subject: 'Novo contato no ApologetIA' }),
    async forward(rcptTo: string, headers?: Headers) {
      forwards.push({ to: rcptTo, headers })
    },
    setReject(reason: string) {
      rejected.push(reason)
    },
    ...overrides,
  }

  return { message, forwards, rejected }
}

function createFakeSendBinding() {
  const sent: SendEmailPayload[] = []
  return {
    sent,
    binding: {
      async send(payload: SendEmailPayload) {
        sent.push(payload)
        return { messageId: `<cf-email-${sent.length}@apologetia.com.br>` }
      },
    },
  }
}

const dummyCtx = {
  waitUntil(_promise: Promise<unknown>) {},
  passThroughOnException() {},
}

describe('apologetia-email-router worker.email()', () => {
  it('fans out an incoming email to every unique verified destination with anti-loop header', async () => {
    const { message, forwards } = createFakeMessage()
    const env: EmailWorkerEnv = {
      STAFF_DESTINATIONS: ' apologeticabrasiladmin@gmail.com , peritomoacir1@gmail.com , APOLOGETICABRASILADMIN@GMAIL.COM ',
    }

    await worker.email(message, env, dummyCtx)

    assert.deepEqual(
      forwards.map((call) => call.to),
      ['apologeticabrasiladmin@gmail.com', 'peritomoacir1@gmail.com'],
    )
    for (const call of forwards) {
      assert.equal(call.headers?.get(FORWARDED_HEADER), '1')
    }
  })

  it('drops already-forwarded messages to prevent infinite forwarding loops', async () => {
    const { message, forwards } = createFakeMessage({
      headers: new Headers({
        subject: 'Loop test',
        [FORWARDED_HEADER]: '1',
      }),
    })
    const env: EmailWorkerEnv = {
      STAFF_DESTINATIONS: 'apologeticabrasiladmin@gmail.com,peritomoacir1@gmail.com',
    }

    await worker.email(message, env, dummyCtx)

    assert.equal(forwards.length, 0)
  })

  it('skips any destination equal to message.to to avoid self-forwarding loops', async () => {
    const { message, forwards } = createFakeMessage({
      to: 'equipe@apologetia.com.br',
    })
    const env: EmailWorkerEnv = {
      STAFF_DESTINATIONS: 'equipe@apologetia.com.br,apologeticabrasiladmin@gmail.com',
    }

    await worker.email(message, env, dummyCtx)

    assert.deepEqual(
      forwards.map((call) => call.to),
      ['apologeticabrasiladmin@gmail.com'],
    )
  })

  it('delivers to remaining destinations when one destination fails (e.g. unverified address)', async () => {
    const delivered: string[] = []
    const { message } = createFakeMessage({
      async forward(rcptTo: string) {
        if (rcptTo === 'peritomoacir1@gmail.com') {
          throw new Error('Destination address not verified')
        }
        delivered.push(rcptTo)
      },
    })
    const env: EmailWorkerEnv = {
      STAFF_DESTINATIONS: 'peritomoacir1@gmail.com,apologeticabrasiladmin@gmail.com',
    }

    await worker.email(message, env, dummyCtx)

    assert.deepEqual(delivered, ['apologeticabrasiladmin@gmail.com'])
  })

  it('rejects cleanly when no valid destinations are configured', async () => {
    const { message, forwards, rejected } = createFakeMessage()
    const env: EmailWorkerEnv = {
      STAFF_DESTINATIONS: ' ,  ',
    }

    await worker.email(message, env, dummyCtx)

    assert.equal(forwards.length, 0)
    assert.equal(rejected.length, 1)
  })
})

describe('apologetia-email-router worker.fetch() POST /send (backend-only secret relay)', () => {
  const SECRET = 'super-secret-relay-token-32-bytes-minimum'

  const baseEnv = () => {
    const { sent, binding } = createFakeSendBinding()
    const env: EmailWorkerEnv = {
      STAFF_DESTINATIONS: 'apologeticabrasiladmin@gmail.com,peritomoacir1@gmail.com',
      NOTIFY_SECRET: SECRET,
      EMAIL: binding,
    }
    return { env, sent }
  }

  it('rejects missing or wrong X-Notify-Secret with 401 and emits no public CORS headers', async () => {
    const { env, sent } = baseEnv()

    const missing = await worker.fetch(
      new Request('https://notify.apologetia.com.br/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://apologetia.com.br' },
        body: JSON.stringify({ subject: 'Hi', html: '<p>Hi</p>', text: 'Hi' }),
      }),
      env,
      dummyCtx,
    )
    assert.equal(missing.status, 401)
    assert.equal(missing.headers.get('Access-Control-Allow-Origin'), null)

    const wrong = await worker.fetch(
      new Request('https://notify.apologetia.com.br/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [NOTIFY_SECRET_HEADER]: 'wrong-secret' },
        body: JSON.stringify({ subject: 'Hi', html: '<p>Hi</p>', text: 'Hi' }),
      }),
      env,
      dummyCtx,
    )
    assert.equal(wrong.status, 401)
    assert.equal(sent.length, 0)
  })

  it('relays pre-rendered HTML + plain-text email to verified staff destinations when X-Notify-Secret matches', async () => {
    const { env, sent } = baseEnv()

    const response = await worker.fetch(
      new Request('https://notify.apologetia.com.br/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [NOTIFY_SECRET_HEADER]: SECRET,
        },
        body: JSON.stringify({
          replyTo: 'maria@email.com',
          subject: 'Busca de igreja - CEP 24020-085',
          html: '<html><body><h1>Nova busca</h1></body></html>',
          text: 'Nova busca de igreja - CEP 24020-085',
        }),
      }),
      env,
      dummyCtx,
    )

    assert.equal(response.status, 200)
    const json = (await response.json()) as { success: boolean; messageId: string }
    assert.equal(json.success, true)
    assert.equal(json.messageId, '<cf-email-1@apologetia.com.br>')

    assert.equal(sent.length, 1)
    assert.deepEqual(sent[0], {
      from: { email: 'equipe@apologetia.com.br', name: 'ApologetIA' },
      to: ['apologeticabrasiladmin@gmail.com', 'peritomoacir1@gmail.com'],
      replyTo: 'maria@email.com',
      subject: 'Busca de igreja - CEP 24020-085',
      html: '<html><body><h1>Nova busca</h1></body></html>',
      text: 'Nova busca de igreja - CEP 24020-085',
    })
  })

  it('rejects invalid payloads with 400 and unknown paths with 404 (including old public /church-search)', async () => {
    const { env, sent } = baseEnv()

    const bad = await worker.fetch(
      new Request('https://notify.apologetia.com.br/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [NOTIFY_SECRET_HEADER]: SECRET },
        body: JSON.stringify({ subject: '', html: '', text: '' }),
      }),
      env,
      dummyCtx,
    )
    assert.equal(bad.status, 400)

    const oldPublic = await worker.fetch(
      new Request('https://notify.apologetia.com.br/church-search', { method: 'POST' }),
      env,
      dummyCtx,
    )
    assert.equal(oldPublic.status, 404)
    assert.equal(sent.length, 0)
  })
})
