export const WORKER_LOGS = {
  ALREADY_SENT: 'E-mail já enviado anteriormente. Limpando o evento sem reenviar.',
  STALE_JOB_SKIPPED: 'Job de um despacho antigo ignorado: o evento já não pertence a ele.',
  SUPPRESSED_SKIPPED: 'Destinatário na lista de supressão: e-mail não enviado e evento encerrado.',
  EXPIRED_JOB_SKIPPED: 'E-mail com link vencido não será enviado; evento removido da Outbox.',
  SEND_FAILED: 'Falha ao enviar o e-mail',
  MAIL_QUEUE_ERROR: 'Erro na MailQueue (Producer)',
  OUTBOX_DISPATCH_QUEUE_ERROR: 'Erro na OutboxDispatchQueue (Producer)',
  FAILURE_HANDLER_ERROR: 'Erro inesperado no tratamento de falha de job do worker.',
} as const
