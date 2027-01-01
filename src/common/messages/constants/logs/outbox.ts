export const OUTBOX_LOGS = {
  // outbox-signal
  SIGNAL_PUBLISH_FAILED:
    'Não foi possível publicar sinal de envio da nova outbox. O cron job continuará funcionando como fallback.',
  SIGNAL_PROCESSING_ERROR: 'Erro ao processar sinal de envio do Outbox',
  UNEXPECTED_CHANNEL: 'Mensagem recebida em canal inesperado. Ignorando.',
  LISTENER_REMOVED: 'Listener anterior de OutboxSignal removido com sucesso',
  SUBSCRIBE_ERROR: 'Erro ao se inscrever no canal de OutboxSignal',
  PUBLISHER_CONNECTED: 'Redis publisher conectado ao outbox-signal',
  PUBLISHER_ERROR: 'Erro no publicador Redis do outbox-signal',
  PUBLISHER_CLOSED: 'Conexão do publicador Redis fechada para outbox-signal',
  SUBSCRIBER_CONNECTED: 'Redis subscriber conectado para outbox-signal',
  SUBSCRIBER_ERROR: 'Erro no assinante Redis do outbox-signal',
  SUBSCRIBER_CLOSED: 'Conexão do assinante Redis fechada para outbox-signal',
  SCHEDULER_CONFIGURED:
    'Agendadores da Outbox configurados: varredura a cada 5 min, retenção às 06:00 UTC (03:00 BRT), analytics às 07:00 UTC (04:00 BRT) e limpeza de falhas às 08:00 UTC (05:00 BRT).',
  // maintenance-scheduler / maintenance-worker
  MAINTENANCE_PHASE_RETRYING: 'Fase de manutenção falhou; o BullMQ fará nova tentativa com backoff antes de desistir.',
  MAINTENANCE_JOB_UNKNOWN: 'Job de manutenção desconhecido recebido na fila; nada a executar.',
  MAINTENANCE_WORKER_STARTED: 'Worker de manutenção iniciado e consumindo a fila.',
  MAINTENANCE_QUEUE_ERROR: 'Erro na fila de manutenção.',
  // outbox-processor
  REVERT_FATAL: 'FATAL: Falha ao reverter status para PENDING. Inconsistência na DB.',
  DISPATCH_REVERTED: 'E-mail não enviado neste ciclo; o evento aguarda a próxima tentativa.',
  MARKED_FAILED: 'E-mail não será mais tentado: evento marcado como FAILED (veja outbox:triage).',
  EXPIRED_EVENT_DELETED: 'Evento expirado removido da Outbox sem despacho (link morto nunca é enviado).',
  // outbox-maintenance
  EXPIRY_SWEEP_DELETED: 'Varredura de expiração: eventos expirados removidos da Outbox.',
  RETENTION_PURGED_NON_TERMINAL:
    'Há eventos PENDING/SENDING antigos na Outbox. Nenhum foi removido — investigar por que não foram enviados.',
  FAILED_PURGED: 'Retenção de falhas: eventos com falha definitiva removidos da Outbox.',
  FAILED_PURGE_ERROR: 'Erro na limpeza de eventos com falha definitiva da Outbox.',
  FIVE_MIN_SWEEP_EXPIRY_ERROR: 'Varredura de 5 min: erro inesperado na varredura de expiração.',
  RETENTION_CRON_ERROR: 'Cron de retenção: erro inesperado.',
} as const
