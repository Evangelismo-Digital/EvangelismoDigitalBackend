/**
 * One-time Constant Contact OAuth bootstrap (Authorization Code flow).
 *
 *   npm run ctct:auth            # stores the refresh token ENCRYPTED in the database (preferred)
 *   npm run ctct:auth -- --reveal  # prints it ONCE, only in an interactive terminal, after confirmation
 *
 * Needs, in .env: CTCT_CLIENT_ID, CTCT_CLIENT_SECRET, CTCT_REDIRECT_URI (registered in
 * the app, e.g. http://127.0.0.1:47823/callback) and, for the default mode,
 * CTCT_TOKEN_ENCRYPTION_KEY plus reachable Postgres and Redis (it also reopens the queue).
 *
 * Never prints the authorization code, the access token or the token response.
 * The callback listener binds to loopback only and closes after one valid
 * callback or five minutes. See docs/constant-contact.md.
 */
import { createInterface } from 'node:readline/promises'
import { isErr } from '../src/common/utils/result'
import { createHttpClient } from '../src/infra/http/axios'
import { prisma } from '../src/infra/database/prisma'
import { CTCT_HTTP_DEFAULTS } from '../src/infra/providers/constant-contact/constant-contact-http'
import { ConstantContactOAuthClient } from '../src/infra/providers/constant-contact/constant-contact-oauth-client'
import { EncryptedTokenStore } from '../src/infra/providers/constant-contact/encrypted-token-store'
import {
  awaitAuthorizationCode,
  buildAuthorizeUrl,
  newOAuthState,
} from '../src/infra/providers/constant-contact/oauth-bootstrap'
import { closeAllRedisConnections } from '../src/infra/redis/clients/clients'
import { closeMarketingSignupQueue, unholdMarketingQueue } from '../src/modules/marketing/jobs/marketing-signup-queue'
import { PrismaMarketingQueueControlRepository } from '../src/modules/marketing/repositories/prisma-marketing-queue-control.repository'
import { PrismaConstantContactCredentialRepository } from '../src/modules/marketing/repositories/prisma-constant-contact-credential.repository'

const CALLBACK_TIMEOUT_MS = 5 * 60 * 1000

function requireEnv(names: string[]): Record<string, string> {
  const values = Object.fromEntries(names.map((name) => [name, process.env[name]?.trim() ?? '']))
  const missing = names.filter((name) => !values[name])
  if (missing.length > 0) {
    throw new Error(`Variáveis ausentes: ${missing.join(', ')}`)
  }
  return values
}

async function obtainRefreshToken(): Promise<string> {
  const env = requireEnv(['CTCT_CLIENT_ID', 'CTCT_CLIENT_SECRET', 'CTCT_REDIRECT_URI'])
  const state = newOAuthState()

  const pending = awaitAuthorizationCode({ redirectUri: env.CTCT_REDIRECT_URI, state, timeoutMs: CALLBACK_TIMEOUT_MS })
  const port = await pending.port
  if (port === 0) {
    const failure = await pending.code
    throw new Error(explainListenFailure(isErr(failure) ? failure.error : 'invalid_redirect'))
  }

  console.log('\nAbra esta URL no navegador e autorize o app (expira em 5 minutos):\n')
  console.log(buildAuthorizeUrl({ clientId: env.CTCT_CLIENT_ID, redirectUri: env.CTCT_REDIRECT_URI, state }))
  console.log(`\nAguardando o retorno em 127.0.0.1:${port} ...`)

  const code = await pending.code
  if (isErr(code)) throw new Error(`Autorização não concluída: ${code.error}`)

  const oauth = new ConstantContactOAuthClient(createHttpClient({ timeout: 10_000, ...CTCT_HTTP_DEFAULTS }), {
    clientId: env.CTCT_CLIENT_ID,
    clientSecret: env.CTCT_CLIENT_SECRET,
  })
  const grant = await oauth.exchangeCode(code.value, env.CTCT_REDIRECT_URI)
  if (isErr(grant)) throw new Error(`Troca do código recusada: ${grant.error.reason}`)
  if (!grant.value.refreshToken)
    throw new Error('A resposta não trouxe refresh token (o escopo offline_access foi concedido?)')

  return grant.value.refreshToken
}

function explainListenFailure(reason: string): string {
  return reason === 'port_in_use'
    ? 'a porta de CTCT_REDIRECT_URI já está em uso por outro programa. Escolha outra, no app do portal e no .env'
    : `CTCT_REDIRECT_URI não pode ser usada: ${reason}`
}

async function storeEncrypted(refreshToken: string): Promise<void> {
  const { CTCT_TOKEN_ENCRYPTION_KEY } = requireEnv(['CTCT_TOKEN_ENCRYPTION_KEY'])
  const key = Buffer.from(CTCT_TOKEN_ENCRYPTION_KEY, 'base64')
  if (key.length !== 32) throw new Error('CTCT_TOKEN_ENCRYPTION_KEY deve ter 32 bytes em base64')

  const store = new EncryptedTokenStore(new PrismaConstantContactCredentialRepository(prisma), key)
  if (isErr(await store.authorize(refreshToken))) {
    throw new Error('Não foi possível gravar o refresh token (tente de novo)')
  }
  console.log('\nRefresh token gravado cifrado no banco. Nada foi exibido.')
  await reopenQueue()
}

/** The queue may be paused because the old token was refused. A pause by hand stays. */
async function reopenQueue(): Promise<void> {
  const lifted = await new PrismaMarketingQueueControlRepository(prisma).liftAutomaticPause()
  if (isErr(lifted))
    throw new Error('Token gravado, mas a fila não foi reaberta: rode "npm run marketing:queue -- resume"')
  await unholdMarketingQueue()
  console.log('Fila de inscrições reaberta; a próxima varredura (até 5 min) entrega o que estava esperando.')
}

async function revealOnce(refreshToken: string): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.CI) {
    throw new Error('--reveal só funciona em um terminal interativo, fora do CI')
  }

  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await prompt.question('\nDigite REVELAR para exibir o refresh token uma única vez: ')
  prompt.close()
  if (answer.trim() !== 'REVELAR') throw new Error('Cancelado: nada foi exibido')

  console.log(`\nCTCT_REFRESH_TOKEN=${refreshToken}`)
  console.log('Guarde-o no cofre de segredos da implantação; não o cole em chats, tickets ou commits.')
}

async function main(): Promise<void> {
  try {
    const refreshToken = await obtainRefreshToken()
    await (process.argv.includes('--reveal') ? revealOnce(refreshToken) : storeEncrypted(refreshToken))
  } catch (error) {
    console.error(`\nFalha: ${error instanceof Error ? error.message : 'erro desconhecido'}`)
    process.exitCode = 1
  } finally {
    await closeMarketingSignupQueue()
    await closeAllRedisConnections()
    await prisma.$disconnect()
  }
}

// Explicit: the application's database pool keeps idle connections, and with them the process, open.
void main().then(() => process.exit())
