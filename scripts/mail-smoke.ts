/**
 * Opt-in smoke test for the real backend mail pipeline (`makeSendEmailUseCase()`).
 * Uses BREVO_* from `.env` and renders the real ApologetIA templates.
 *
 *   npm run mail:smoke -- --to=equipe@apologetia.com.br
 *   npm run mail:smoke -- --to=equipe@apologetia.com.br --template=welcome --decision=true
 */
import { env } from '../src/config/env/index'
import { isErr } from '../src/common/utils/result'
import { makeSendEmailUseCase } from '../src/infra/mail/factories/make-send-email.service'
import { buildSmokeMailRequests, parseSmokeArgs } from '../src/infra/mail/mail-smoke-builder'

async function main() {
  const args = parseSmokeArgs(process.argv.slice(2))
  const useCase = makeSendEmailUseCase()

  console.log(`Provedor ativo: brevo | Remetente: ${env.BREVO_SENDER_EMAIL}`)

  const requests = await buildSmokeMailRequests({
    ...args,
    assetsBaseUrl: env.EMAIL_ASSETS_BASE_URL,
    replyToEmail: env.BREVO_REPLY_TO_EMAIL,
  })

  for (const request of requests) {
    const result = await useCase.execute(request)
    if (isErr(result)) {
      console.error(`Falha ao enviar "${request.subject}" para ${request.to}:`, result.error.cause ?? result.error.message)
      process.exitCode = 1
      return
    }
    console.log(
      `Aceito (${result.value.response}) | assunto="${request.subject}" | to=${request.to} | messageId=${result.value.messageId}`,
    )
  }
}

void main()
