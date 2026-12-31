# 0001 — Webhook Transacional da Brevo para Lista de Supressão de E-mails

Adotamos uma tabela local `email_suppressions` alimentada em tempo real pelo endpoint autenticado `POST /webhooks/brevo`, consultada pelo `MailWorker` antes de qualquer chamada à API da Brevo. Com a cota do plano Free limitada a 300 e-mails/dia, continuar enviando para endereços com bounce definitivo, reclamação de spam ou bloqueio desperdiça créditos diários e degrada a reputação do domínio `apologetia.com.br`.

## Opções consideradas

- **Confiar apenas na supressão interna da Brevo (rejeitada):** a requisição ainda consome latência/rate-limit de saída, pode contabilizar tentativas e mantém eventos repetidos falhando na outbox sem visibilidade local.
- **Polling periódico na API de eventos da Brevo (rejeitada):** introduz atraso entre o bounce e o bloqueio, adiciona custo de requisições extras e complexidade de cursor.
- **Webhook transacional autenticado + tabela local `email_suppressions` (escolhida):** bloqueio imediato antes da chamada HTTP à Brevo (0 créditos gastos), autenticação em tempo constante via header `x-brevo-webhook-secret` (`BREVO_WEBHOOK_SECRET`) e isolamento de falhas por destinatário (e-mails de equipe via Cloudflare Email Worker continuam sendo entregues mesmo se o e-mail do visitante estiver suprimido).

## Consequências e configuração obrigatória em produção

- **Rotação e provisionamento de segredo:** definir `BREVO_WEBHOOK_SECRET` com um valor aleatório forte no ambiente de produção (nunca versionar no Git). Sem esse segredo configurado, o endpoint retorna `401 Unauthorized` por padrão (fail-closed).
- **Cadastro no painel da Brevo (ação manual obrigatória no deploy):** cadastrar o webhook transacional no painel da Brevo apontando para `https://<seu-dominio-api>/webhooks/brevo` com o header `x-brevo-webhook-secret` (mesmo valor de `BREVO_WEBHOOK_SECRET`) assinado para os seguintes eventos:
  - `hard_bounce`
  - `spam`
  - `blocked`
  - `invalid_email`
- **Eventos fora dessa lista** (como `delivered`, `opened` ou `soft_bounce`) são aceitos com `200 OK` (`{ ok: true, suppressed: false }`) sem adicionar o endereço à lista de supressão.
- **Referências no código:**
  - Controller: [`brevo-webhook.controller.ts`](../../src/modules/webhooks/controllers/brevo-webhook.controller.ts)
  - Repositório: [`prisma-email-suppression.repository.ts`](../../src/infra/mail/repositories/prisma-email-suppression.repository.ts)
  - Checagem pré-envio: [`mail-worker.ts`](../../src/infra/mail/workers/mail-worker.ts)
