# 0001 — Webhook Transacional da Brevo para Lista de Supressão de E-mails

Adotamos uma tabela local `email_suppressions` alimentada em tempo real pelo endpoint autenticado `POST /webhooks/brevo`, consultada pelo `MailWorker` antes de qualquer chamada à API da Brevo. Com a cota do plano Free limitada a 300 e-mails/dia, continuar enviando para endereços com bounce definitivo, reclamação de spam ou bloqueio desperdiça créditos diários e degrada a reputação do domínio `apologetia.com.br`.

## Opções consideradas

- **Confiar apenas na supressão interna da Brevo (rejeitada):** a requisição ainda consome latência/rate-limit de saída, pode contabilizar tentativas e mantém eventos repetidos falhando na outbox sem visibilidade local.
- **Polling periódico na API de eventos da Brevo (rejeitada):** introduz atraso entre o bounce e o bloqueio, adiciona custo de requisições extras e complexidade de cursor.
- **Webhook transacional autenticado + tabela local `email_suppressions` (escolhida):** bloqueio imediato antes da chamada HTTP à Brevo (0 créditos gastos), autenticação em tempo constante via header `x-brevo-webhook-secret` (`BREVO_WEBHOOK_SECRET`) e isolamento de falhas por destinatário (e-mails de equipe via Cloudflare Email Worker continuam sendo entregues mesmo se o e-mail do visitante estiver suprimido).

## Regras de supressão (decisão de 2026-12-31)

- O e-mail para um endereço suprimido não é enviado: o evento é apagado na hora e contado em `emails_skipped_total{reason="suppressed"}`. Não vira `FAILED`.
- **Exceção:** a redefinição de senha ainda é enviada a quem marcou spam ou foi bloqueado (`SPAM`, `BLOCKED`), porque foi a própria pessoa que pediu. Endereço inválido ou inexistente (`HARD_BOUNCE`, `INVALID_EMAIL`) nunca recebe nada.
- Para ver ou liberar um endereço: `npm run outbox:triage suppressed` e `npm run outbox:triage unsuppress <e-mail>`. A Brevo mantém a própria lista de bloqueio: pode ser preciso liberar o endereço lá também.
- Se o banco não responder, o webhook devolve `429`, o único status que faz a Brevo tentar de novo.

## Consequências e configuração obrigatória em produção

- **Rotação e provisionamento de segredo:** definir `BREVO_WEBHOOK_SECRET` com um valor aleatório forte no ambiente de produção (nunca versionar no Git). Sem esse segredo configurado, o endpoint retorna `401 Unauthorized` por padrão (fail-closed), e a API avisa no log ao iniciar.
- **Cadastro no painel da Brevo (ação manual obrigatória no deploy):** cadastrar o webhook transacional no painel da Brevo apontando para `https://<seu-dominio-api>/webhooks/brevo` com o header `x-brevo-webhook-secret` (mesmo valor de `BREVO_WEBHOOK_SECRET`) assinado para os seguintes eventos:
  - `hard_bounce`
  - `spam`
  - `blocked`
  - `invalid_email`
  Pela API (`POST /v3/webhooks`) os nomes são outros: `hardBounce`, `spam`, `blocked` e `invalid`.
- **Situação em 2026-12-31:** webhook cadastrado na conta (id `2759070`) para `https://api.apologetia.com.br/webhooks/brevo`, com o segredo do `.env` da máquina de desenvolvimento. Falta criar esse endereço no DNS, apontando para a VPS, e usar **o mesmo** `BREVO_WEBHOOK_SECRET` lá. Para trocar o segredo, troque também no cadastro. O caminho inteiro foi provado com um aviso real da Brevo, por um endereço temporário.
- **Conferir de novo, inclusive na VPS:** `npm run test:mail:live` (envia dois e-mails de verdade e confere o cadastro do webhook).
- **Eventos fora dessa lista** (como `delivered`, `opened` ou `soft_bounce`) são aceitos com `200 OK` (`{ ok: true, suppressed: false }`) sem adicionar o endereço à lista de supressão.
- **Referências no código:**
  - Controller: [`brevo-webhook.controller.ts`](../../src/modules/webhooks/controllers/brevo-webhook.controller.ts)
  - Repositório: [`prisma-email-suppression.repository.ts`](../../src/infra/mail/repositories/prisma-email-suppression.repository.ts)
  - Checagem pré-envio: [`attempt-send.ts`](../../src/infra/mail/workers/attempt-send.ts)
