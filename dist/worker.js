"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// src/infra/sentry/init.ts
var import_node = require("@sentry/node");
var import_profiling_node = require("@sentry/profiling-node");

// src/config/env/index.ts
var import_config = require("dotenv/config");
var import_zod2 = require("zod");
var import_ms = __toESM(require("ms"));

// src/common/messages/constants/env/env.ts
var ENV_CONSTANTS = {
  INVALID_VARIABLES: "Invalid environment variables. Please check your .env file or environment configuration."
};

// src/config/env/optional-env.ts
var import_zod = require("zod");
function optionalEnv(schema) {
  return import_zod.z.preprocess((value) => value === "" ? void 0 : value, schema.optional());
}

// src/config/env/index.ts
var envSchema = import_zod2.z.object({
  // Environment
  NODE_ENV: import_zod2.z.enum(["development", "staging", "production", "test"]).default("development"),
  LOG_LEVEL: import_zod2.z.enum(["info", "debug", "warn", "error", "trace"]).default("info"),
  // Database
  DATABASE_URL: import_zod2.z.url(),
  DATABASE_URL_LOCAL: optionalEnv(import_zod2.z.url()),
  // Only used by `prisma migrate diff`/`migrate dev` (prisma.config.ts); Prisma 7
  // dropped the --shadow-database-url CLI flag, so this must come from config.
  SHADOW_DATABASE_URL: optionalEnv(import_zod2.z.url()),
  DB_POOL_MAX: import_zod2.z.coerce.number().int().positive().default(10),
  DB_POOL_MIN: import_zod2.z.coerce.number().int().positive().default(2),
  DB_CONNECTION_TIMEOUT: import_zod2.z.coerce.number().int().positive().default((0, import_ms.default)("10s")),
  /** Without it, a database that stops answering holds each request, and /health, forever. */
  DB_QUERY_TIMEOUT: import_zod2.z.coerce.number().int().positive().default((0, import_ms.default)("10s")),
  DB_IDLE_TIMEOUT: import_zod2.z.coerce.number().int().positive().default((0, import_ms.default)("30s")),
  // Redis
  REDIS_HOST: import_zod2.z.string().default("localhost"),
  REDIS_PORT: import_zod2.z.coerce.number().default(6379),
  REDIS_PASSWORD: optionalEnv(import_zod2.z.string()),
  // Logical database. The suites use their own (.env.test), so they never touch development keys.
  REDIS_DB: import_zod2.z.coerce.number().int().min(0).max(15).default(0),
  REDIS_LOG_OUTAGE_INTERVAL_MS: import_zod2.z.coerce.number().int().positive().default((0, import_ms.default)("30s")),
  // Health probe for ingress rate limiting. Bounded on both ends deliberately:
  // below a second it becomes traffic against Redis for no extra fidelity, and
  // above five minutes an outage could pass unnoticed between two observations.
  REDIS_RATE_LIMIT_HEALTH_INTERVAL_MS: import_zod2.z.coerce.number().int().min((0, import_ms.default)("1s")).max((0, import_ms.default)("5m")).default((0, import_ms.default)("15s")),
  // Metrics
  METRICS_ENABLED: import_zod2.z.enum(["true", "false"]).transform((v) => v === "true").default(true),
  METRICS_API_PORT: import_zod2.z.coerce.number().default(9091),
  METRICS_WORKER_PORT: import_zod2.z.coerce.number().default(9092),
  // Grafana (used in docker-compose.monitoring.yml)
  GRAFANA_ADMIN_PASSWORD: import_zod2.z.string().min(8),
  // App
  APP_NAME: import_zod2.z.string().default("Backend Template Reborn"),
  APP_PORT: import_zod2.z.coerce.number().default(3e3),
  JWT_SECRET: import_zod2.z.string().min(60, "JWT secret must be at least 60 characters long"),
  FRONTEND_URL: import_zod2.z.url().default("http://localhost:5173"),
  // Which peers may set X-Forwarded-For (see trust-proxy.ts). Default: nobody.
  TRUST_PROXY: import_zod2.z.string().optional(),
  // Serve /docs and the OpenAPI document (see api-docs.ts). Default: everywhere but production.
  API_DOCS_ENABLED: import_zod2.z.enum(["true", "false"]).optional(),
  HASH_SALT_ROUNDS: import_zod2.z.coerce.number().default(12),
  // HTTP rate limits (test overrides supported via env)
  HTTP_RATE_LIMIT_GLOBAL_MAX: import_zod2.z.coerce.number().int().positive().default(300),
  HTTP_RATE_LIMIT_GLOBAL_TIME_WINDOW: import_zod2.z.string().default("1 minute"),
  HTTP_RATE_LIMIT_AUTH_SESSION_MAX: import_zod2.z.coerce.number().int().positive().default(15),
  HTTP_RATE_LIMIT_AUTH_SESSION_TIME_WINDOW: import_zod2.z.string().default("1 minute"),
  HTTP_RATE_LIMIT_AUTH_REGISTER_MAX: import_zod2.z.coerce.number().int().positive().default(5),
  HTTP_RATE_LIMIT_AUTH_REGISTER_TIME_WINDOW: import_zod2.z.string().default("1 minute"),
  HTTP_RATE_LIMIT_AUTH_FORGOT_PASSWORD_MAX: import_zod2.z.coerce.number().int().positive().default(5),
  HTTP_RATE_LIMIT_AUTH_FORGOT_PASSWORD_TIME_WINDOW: import_zod2.z.string().default("1 hour"),
  HTTP_RATE_LIMIT_AUTH_RESET_PASSWORD_MAX: import_zod2.z.coerce.number().int().positive().default(5),
  HTTP_RATE_LIMIT_AUTH_RESET_PASSWORD_TIME_WINDOW: import_zod2.z.string().default("1 hour"),
  HTTP_RATE_LIMIT_USERS_LIST_MAX: import_zod2.z.coerce.number().int().positive().default(20),
  HTTP_RATE_LIMIT_USERS_LIST_TIME_WINDOW: import_zod2.z.string().default("1 hour"),
  HTTP_RATE_LIMIT_USERS_DELETE_MAX: import_zod2.z.coerce.number().int().positive().default(10),
  HTTP_RATE_LIMIT_USERS_DELETE_TIME_WINDOW: import_zod2.z.string().default("1 hour"),
  HTTP_RATE_LIMIT_CHURCHES_NEAREST_MAX: import_zod2.z.coerce.number().int().positive().default(3e4),
  HTTP_RATE_LIMIT_CHURCHES_NEAREST_TIME_WINDOW: import_zod2.z.string().default("1 minute"),
  HTTP_RATE_LIMIT_CHURCHES_SEARCH_LEADS_MAX: import_zod2.z.coerce.number().int().positive().default(30),
  HTTP_RATE_LIMIT_CHURCHES_SEARCH_LEADS_TIME_WINDOW: import_zod2.z.string().default("1 minute"),
  HTTP_RATE_LIMIT_FORMS_SUBMIT_MAX: import_zod2.z.coerce.number().int().positive().default(60),
  HTTP_RATE_LIMIT_FORMS_SUBMIT_TIME_WINDOW: import_zod2.z.string().default("1 minute"),
  HTTP_RATE_LIMIT_HEALTH_CHECK_MAX: import_zod2.z.coerce.number().int().positive().default(120),
  HTTP_RATE_LIMIT_HEALTH_CHECK_TIME_WINDOW: import_zod2.z.string().default("1 minute"),
  // Analytics ingestion — tighter than the 300/min global default, because each
  // route has a known shape of legitimate use. `/session` is called once at
  // boot and again on logout; `/identify` once per login; only `/events` is
  // called repeatedly, and it batches up to 50 events per request.
  HTTP_RATE_LIMIT_ANALYTICS_SESSION_MAX: import_zod2.z.coerce.number().int().positive().default(5),
  HTTP_RATE_LIMIT_ANALYTICS_SESSION_TIME_WINDOW: import_zod2.z.string().default("1 minute"),
  HTTP_RATE_LIMIT_ANALYTICS_EVENTS_MAX: import_zod2.z.coerce.number().int().positive().default(60),
  HTTP_RATE_LIMIT_ANALYTICS_EVENTS_TIME_WINDOW: import_zod2.z.string().default("1 minute"),
  HTTP_RATE_LIMIT_ANALYTICS_IDENTIFY_MAX: import_zod2.z.coerce.number().int().positive().default(5),
  HTTP_RATE_LIMIT_ANALYTICS_IDENTIFY_TIME_WINDOW: import_zod2.z.string().default("1 minute"),
  HTTP_RATE_LIMIT_ANALYTICS_READ_MAX: import_zod2.z.coerce.number().int().positive().default(60),
  HTTP_RATE_LIMIT_ANALYTICS_READ_TIME_WINDOW: import_zod2.z.string().default("1 minute"),
  // Circuit breaker (resilient provider + cache policies)
  // Enabled by default: when off, the policy stack is *composed* without a
  // breaker rather than branching per call, so the flag costs nothing at runtime.
  CIRCUIT_BREAKER_ENABLED: import_zod2.z.enum(["true", "false"]).transform((v) => v === "true").default(true),
  // Fraction of calls that must fail within the sampling window before the
  // circuit opens. Exclusive bounds: 0 would trip on a healthy provider and 1
  // could never trip, so both are configuration mistakes rather than settings.
  CIRCUIT_BREAKER_FAILURE_THRESHOLD: import_zod2.z.coerce.number().gt(0).lt(1).default(0.5),
  CIRCUIT_BREAKER_SAMPLING_WINDOW_MS: import_zod2.z.coerce.number().int().positive().default((0, import_ms.default)("30s")),
  // Minimum throughput before the breaker may open, so a single failure during
  // an idle period cannot suspend a provider.
  CIRCUIT_BREAKER_MIN_THROUGHPUT: import_zod2.z.coerce.number().int().positive().default(5),
  CIRCUIT_BREAKER_HALF_OPEN_AFTER_MS: import_zod2.z.coerce.number().int().positive().default((0, import_ms.default)("10s")),
  SENTRY_DSN: optionalEnv(import_zod2.z.string()),
  SENTRY_TRACES_SAMPLE_RATE: import_zod2.z.coerce.number().min(0).max(1).default(0.2),
  SENTRY_PROFILE_SAMPLE_RATE: import_zod2.z.coerce.number().min(0).max(1).default(0.1),
  // SMTP
  SMTP_EMAIL: import_zod2.z.email(),
  SMTP_PASSWORD: import_zod2.z.string().min(1),
  SMTP_PORT: import_zod2.z.coerce.number(),
  SMTP_HOST: import_zod2.z.string().min(1),
  SMTP_SECURE: import_zod2.z.enum(["true", "false"]).transform((val) => val === "true"),
  // Pooling do nodemailer. Os limites são conservadores de propósito: o alvo é
  // o SMTP do Gmail, e estourar a cota de envio custa a conta, não só o lote.
  SMTP_POOL_MAX_CONNECTIONS: import_zod2.z.coerce.number().int().positive().default(3),
  SMTP_POOL_MAX_MESSAGES: import_zod2.z.coerce.number().int().positive().default(100),
  SMTP_POOL_RATE_LIMIT: import_zod2.z.coerce.number().int().positive().default(5),
  SMTP_POOL_RATE_DELTA_MS: import_zod2.z.coerce.number().int().positive().default(1e3),
  // Rate limiter nativo do BullMQ no worker de e-mail (coordenado via Redis entre pods).
  // Garante vazão global controlada para o SMTP do Gmail independentemente do número de réplicas.
  MAIL_RATE_LIMIT_MAX: import_zod2.z.coerce.number().int().positive().default(2),
  MAIL_RATE_LIMIT_DURATION_MS: import_zod2.z.coerce.number().int().positive().default(1e3),
  // Timeouts defensivos: impedem que um servidor SMTP travado bloqueie o chamador (padrões do Nodemailer chegam a 10 min)
  // Breaker do SMTP — deliberadamente separado do CIRCUIT_BREAKER_* dos
  // provedores: o perfil de tráfego não tem nada a ver (um punhado de mensagens
  // por minuto contra uma consulta por requisição), então uma janela de
  // amostragem boa para um é errada para o outro. Compartilhar também faria
  // CIRCUIT_BREAKER_ENABLED=false desligar o breaker do e-mail sem querer.
  SMTP_CIRCUIT_BREAKER_ENABLED: import_zod2.z.enum(["true", "false"]).transform((v) => v === "true").default(true),
  SMTP_CIRCUIT_BREAKER_FAILURE_THRESHOLD: import_zod2.z.coerce.number().gt(0).lt(1).default(0.5),
  SMTP_CIRCUIT_BREAKER_SAMPLING_WINDOW_MS: import_zod2.z.coerce.number().int().positive().default((0, import_ms.default)("60s")),
  // Vazão mínima baixa porque o envio é esporádico: exigir RPS de provedor aqui
  // significaria que o breaker nunca abriria num serviço que manda e-mail aos poucos.
  SMTP_CIRCUIT_BREAKER_MIN_THROUGHPUT: import_zod2.z.coerce.number().int().positive().default(2),
  SMTP_CIRCUIT_BREAKER_HALF_OPEN_AFTER_MS: import_zod2.z.coerce.number().int().positive().default((0, import_ms.default)("30s")),
  SMTP_CONNECTION_TIMEOUT_MS: import_zod2.z.coerce.number().int().positive().default(5e3),
  SMTP_GREETING_TIMEOUT_MS: import_zod2.z.coerce.number().int().positive().default(5e3),
  SMTP_SOCKET_TIMEOUT_MS: import_zod2.z.coerce.number().int().positive().default(1e4),
  // Brevo transactional e-mail (v3 REST API — único provedor ativo, sem fallback para Nodemailer)
  BREVO_API_KEY: import_zod2.z.string().min(1, "BREVO_API_KEY is required"),
  BREVO_SENDER_EMAIL: import_zod2.z.email("BREVO_SENDER_EMAIL is required"),
  BREVO_SENDER_NAME: import_zod2.z.string().min(1).default("ApologetIA"),
  BREVO_REPLY_TO_EMAIL: optionalEnv(import_zod2.z.email()),
  BREVO_API_BASE_URL: import_zod2.z.url().default("https://api.brevo.com"),
  BREVO_TIMEOUT_MS: import_zod2.z.coerce.number().int().positive().default(1e4),
  BREVO_WEBHOOK_SECRET: optionalEnv(import_zod2.z.string().min(16)),
  EMAIL_ASSETS_BASE_URL: import_zod2.z.url().default("https://evangelismo-digital-sage.vercel.app"),
  // Cloudflare Email Worker relay (notificações internas de busca de igrejas, 0 créditos Brevo)
  CLOUDFLARE_EMAIL_NOTIFY_URL: import_zod2.z.url().default("https://notify.apologetia.com.br/send"),
  CLOUDFLARE_EMAIL_NOTIFY_SECRET: optionalEnv(import_zod2.z.string().min(16)),
  CLOUDFLARE_EMAIL_NOTIFY_TIMEOUT_MS: import_zod2.z.coerce.number().int().positive().default(1e4),
  // ADMIN EMAIL (also used by Alertmanager; kept as single email)
  ADMIN_EMAIL: import_zod2.z.email(),
  // Optional single staff routing address (e.g. Cloudflare Email Routing group).
  // Falls back to ADMIN_EMAIL when empty/unset.
  STAFF_EMAIL: optionalEnv(import_zod2.z.email()),
  // Seed data (dev/local only — override for anything beyond a throwaway local DB)
  SEED_ADMIN_PASSWORD: import_zod2.z.string().min(8).default("ChangeMe123!SeedAdmin"),
  // Address Providers
  AWESOME_API_URL: import_zod2.z.string(),
  //Also geocoding provider
  AWESOME_API_TOKEN: import_zod2.z.string().min(1),
  VIACEP_API_URL: import_zod2.z.string(),
  BRASIL_API_URL: import_zod2.z.string(),
  // Geocoding Providers
  // Nominatim (Fallback)
  NOMINATIM_API_URL: import_zod2.z.string(),
  LOCATION_IQ_API_URL: import_zod2.z.string().default("https://us1.locationiq.com/v1"),
  LOCATION_IQ_API_TOKEN: import_zod2.z.string().min(1),
  // OpenRouteService — last routing fallback, after Geoapify. The profile is appended
  // to this base URL per request (`/foot-walking`, `/driving-car`, ...).
  OPENROUTESERVICE_MATRIX_API_URL: import_zod2.z.url().default("https://api.openrouteservice.org/v2/matrix"),
  OPENROUTESERVICE_API_TOKEN: import_zod2.z.string().min(1, "OPENROUTESERVICE_API_TOKEN is required"),
  // Geoapify Route Matrix — primary routing provider; OpenRouteService is the fallback.
  GEOAPIFY_ROUTE_MATRIX_API_URL: import_zod2.z.url().default("https://api.geoapify.com/v1/routematrix"),
  GEOAPIFY_API_TOKEN: import_zod2.z.string().min(1, "GEOAPIFY_API_TOKEN is required"),
  // No `.default(...)`, deliberately. The value that used to sit here was
  // committed to the repository and applied in every NODE_ENV, so forgetting the
  // variable in a deploy did not fail the boot — it silently signed production
  // cookies with a key anyone could read from git history. `JWT_SECRET` above was
  // already declared without a default; this aligns the two.
  COOKIE_SECRET: import_zod2.z.string().min(32, "Cookie secret must be at least 32 characters long"),
  // Rotation window: `@fastify/cookie` signs with the first secret and accepts a
  // signature from any of them, so a new key can be deployed without
  // invalidating the 13-month visitor cookies already in the wild. Promote the
  // current value here, generate a new COOKIE_SECRET, deploy, and drop this one
  // after a window at least as long as the longest-lived cookie.
  // `optionalEnv` because an operator finishing a rotation blanks the value far
  // more often than they delete the line, and blank must mean unset.
  // Shared secret proving a request arrived through the Next.js first-party
  // proxy rather than straight off the internet. The proxy is what makes the
  // analytics cookies first-party at all (see docs/analytics-cookie-architecture
  // §2), so a request that bypasses it is either a misconfiguration or an
  // attempt to write analytics directly — both answered with 401.
  //
  // Required in every NODE_ENV, with no default, for the same reason
  // COOKIE_SECRET is: a gate that silently disables itself when a variable is
  // missing is not a gate. Tests and local tooling send the header explicitly.
  ANALYTICS_PROXY_SECRET: import_zod2.z.string().min(32, "Analytics proxy secret must be at least 32 characters long"),
  // Whether identity stitching reaches BACKWARDS over a visitor's earlier
  // anonymous sessions. Off by default, and behind a flag because it is a
  // privacy decision rather than a technical one: enabling it retroactively
  // attaches browsing that happened before the person identified themselves.
  // Retention windows (§5.3), in days. Events and sessions outlive the visitor
  // cookie by a month so a visitor's final session is never truncated mid-window;
  // visitors go at the 13-month ceiling the cookie itself uses.
  ANALYTICS_RETENTION_EVENTS_DAYS: import_zod2.z.coerce.number().int().positive().default(425),
  ANALYTICS_RETENTION_SESSIONS_DAYS: import_zod2.z.coerce.number().int().positive().default(425),
  ANALYTICS_RETENTION_VISITORS_DAYS: import_zod2.z.coerce.number().int().positive().default(395),
  ANALYTICS_BACKFILL_IDENTITY: import_zod2.z.enum(["true", "false"]).transform((v) => v === "true").default(false),
  COOKIE_SECRET_PREVIOUS: optionalEnv(import_zod2.z.string().min(32, "Previous cookie secret must be at least 32 characters long")),
  // Whether POST /forms/submit-form queues its own confirmation + staff e-mails.
  // Off by default: the frontend's Web3Forms submission already notifies both,
  // and the route is now called alongside it. The form row is written either way.
  FORMS_NOTIFICATION_EMAILS_ENABLED: import_zod2.z.enum(["true", "false"]).transform((v) => v === "true").default(false),
  // Constant Contact (consent-gated signup to the marketing list). Every value is
  // a raw optional string ON PURPOSE: a misconfigured marketing integration must
  // disable itself with one warning (resolveConstantContactConfig), never stop
  // the API from booting. See docs/constant-contact.md.
  CTCT_ENABLED: optionalEnv(import_zod2.z.string()),
  CTCT_CLIENT_ID: optionalEnv(import_zod2.z.string()),
  CTCT_CLIENT_SECRET: optionalEnv(import_zod2.z.string()),
  CTCT_REFRESH_TOKEN: optionalEnv(import_zod2.z.string()),
  CTCT_LIST_ID: optionalEnv(import_zod2.z.string()),
  CTCT_TOKEN_ENCRYPTION_KEY: optionalEnv(import_zod2.z.string()),
  // Only read by scripts/ctct-auth.ts (one-time OAuth bootstrap).
  CTCT_REDIRECT_URI: optionalEnv(import_zod2.z.string()),
  // Test gate for the live read-only check; never read by the runtime.
  CTCT_INTEGRATION: optionalEnv(import_zod2.z.string()),
  // Load ceiling for ALL workers together (BullMQ global limits), not per worker.
  MARKETING_SIGNUP_GLOBAL_CONCURRENCY: import_zod2.z.coerce.number().int().positive().default(1),
  MARKETING_SIGNUP_MAX_PER_SECOND: import_zod2.z.coerce.number().int().positive().default(1),
  // Stub endpoints for the end-to-end suite only (a local mock server). Unset in
  // every real deployment: the defaults are Constant Contact's own hosts.
  CTCT_API_BASE_URL: optionalEnv(import_zod2.z.url()),
  CTCT_AUTH_TOKEN_URL: optionalEnv(import_zod2.z.url())
});
var _env = envSchema.safeParse(process.env);
if (!_env.success) {
  process.stderr.write(`Vari\xE1veis de ambiente inv\xE1lidas: ${JSON.stringify(import_zod2.z.treeifyError(_env.error), null, 2)}
`);
  throw new Error(ENV_CONSTANTS.INVALID_VARIABLES);
}
var env = _env.data;

// src/infra/sentry/init.ts
function initSentry() {
  if (!env.SENTRY_DSN) {
    return;
  }
  (0, import_node.init)({
    dsn: env.SENTRY_DSN,
    environment: env.NODE_ENV,
    integrations: [(0, import_profiling_node.nodeProfilingIntegration)()],
    tracesSampleRate: env.SENTRY_TRACES_SAMPLE_RATE,
    profileSessionSampleRate: env.SENTRY_PROFILE_SAMPLE_RATE,
    profileLifecycle: "trace"
  });
}

// src/common/messages/constants/cron/cron.ts
var CRON_SCHEDULES = {
  /** Every 5 minutes (expiry sweep + marketing recovery) */
  EVERY_FIVE_MINUTES: "0 */5 * * * *",
  /** 06:00 UTC (03:00 BRT) — general retention & audit of valid old outbox rows */
  RETENTION_PURGE_UTC: "0 0 6 * * *",
  /** 07:00 UTC (04:00 BRT) — analytics retention, 1h after general retention */
  ANALYTICS_RETENTION_UTC: "0 0 7 * * *",
  /** 08:00 UTC (05:00 BRT) — purge FAILED outbox events >= 7 days since failedAt */
  FAILED_JOBS_CLEANUP_UTC: "0 0 8 * * *"
};

// src/common/messages/constants/queue/queue.ts
var QUEUE = {
  NAMES: {
    MAIL: "mail-queue",
    MAINTENANCE: "maintenance-queue",
    OUTBOX_DISPATCH: "outbox-dispatch-queue",
    OUTBOX_RECOVERY: "outbox-recovery-queue",
    MARKETING_SIGNUP: "marketing-signup-queue"
  },
  JOBS: {
    OUTBOX_DISPATCH: "outbox-dispatch",
    OUTBOX_RECOVERY: "recover-outbox-events",
    FIVE_MIN_SWEEP: "five-min-sweep",
    MIDNIGHT_SCAN: "midnight-scan",
    RETENTION_PURGE: "retention-purge",
    ANALYTICS_RETENTION: "analytics-retention",
    FAILED_JOBS_CLEANUP: "failed-jobs-cleanup",
    FAILED_JOBS_CONTINUATION: "failed-jobs-cleanup-continuation",
    EXPIRY_SWEEP_CONTINUATION: "expiry-sweep-continuation",
    MARKETING_SIGNUP: "marketing-signup"
  },
  SCHEDULER_IDS: {
    OUTBOX_RECOVERY: "outbox-recovery",
    FIVE_MIN_SWEEP: "maintenance:five-min-sweep",
    MIDNIGHT_SCAN: "maintenance:midnight-scan",
    RETENTION_PURGE: "maintenance:retention-purge",
    ANALYTICS_RETENTION: "maintenance:analytics-retention",
    FAILED_JOBS_CLEANUP: "maintenance:failed-jobs-cleanup"
  }
};

// src/common/messages/constants/logs/outbox.ts
var OUTBOX_LOGS = {
  // outbox-signal
  SIGNAL_PUBLISH_FAILED: "N\xE3o foi poss\xEDvel publicar sinal de envio da nova outbox. O cron job continuar\xE1 funcionando como fallback.",
  SIGNAL_PROCESSING_ERROR: "Erro ao processar sinal de envio do Outbox",
  UNEXPECTED_CHANNEL: "Mensagem recebida em canal inesperado. Ignorando.",
  LISTENER_REMOVED: "Listener anterior de OutboxSignal removido com sucesso",
  SUBSCRIBE_ERROR: "Erro ao se inscrever no canal de OutboxSignal",
  PUBLISHER_CONNECTED: "Redis publisher conectado ao outbox-signal",
  PUBLISHER_ERROR: "Erro no publicador Redis do outbox-signal",
  PUBLISHER_CLOSED: "Conex\xE3o do publicador Redis fechada para outbox-signal",
  SUBSCRIBER_CONNECTED: "Redis subscriber conectado para outbox-signal",
  SUBSCRIBER_ERROR: "Erro no assinante Redis do outbox-signal",
  SUBSCRIBER_CLOSED: "Conex\xE3o do assinante Redis fechada para outbox-signal",
  // outbox-cron
  CRON_START: "Cron de meia-noite: iniciando varredura de seguran\xE7a da Outbox...",
  PHASE1_DONE: "Fase 1 (recupera\xE7\xE3o SENDING): conclu\xEDda.",
  PHASE1_ERROR: "Fase 1 (recupera\xE7\xE3o SENDING): erro inesperado.",
  PHASE2_DONE: "Fase 2 (eventos PENDING): conclu\xEDda.",
  PHASE2_ERROR: "Fase 2 (eventos PENDING): erro inesperado.",
  SCAN_DONE: "Varredura de seguran\xE7a da Outbox conclu\xEDda.",
  SCHEDULER_CONFIGURED: "Agendadores da Outbox configurados: varredura a cada 5 min, reten\xE7\xE3o \xE0s 06:00 UTC (03:00 BRT), analytics \xE0s 07:00 UTC (04:00 BRT) e limpeza de falhas \xE0s 08:00 UTC (05:00 BRT).",
  // maintenance-scheduler / maintenance-worker
  MAINTENANCE_PHASE_RETRYING: "Fase de manuten\xE7\xE3o falhou; o BullMQ far\xE1 nova tentativa com backoff antes de desistir.",
  MAINTENANCE_JOB_UNKNOWN: "Job de manuten\xE7\xE3o desconhecido recebido na fila; nada a executar.",
  MAINTENANCE_WORKER_STARTED: "Worker de manuten\xE7\xE3o iniciado e consumindo a fila.",
  MAINTENANCE_QUEUE_ERROR: "Erro na fila de manuten\xE7\xE3o.",
  // outbox-processor
  SKIPPED_ANOTHER_RUNNING: "processPendingEvents: Processamento ignorado. Outra inst\xE2ncia j\xE1 est\xE1 rodando.",
  STATUS_UPDATE_FAILED: "Falha ao atualizar status para SENDING. Evento permanece em PENDING.",
  REVERT_FATAL: "FATAL: Falha ao reverter status para PENDING. Inconsist\xEAncia na DB.",
  DISPATCH_REVERTED: "Falha no dispatch, revertido para PENDING",
  MARKED_FAILED: "Evento excedeu o n\xFAmero m\xE1ximo de tentativas de despacho e foi marcado como FAILED.",
  FAILED_MARK_ERROR: "Falha ao marcar evento como FAILED no banco de dados.",
  EXPIRED_EVENT_DELETED: "Evento expirado removido da Outbox sem despacho (link morto nunca \xE9 enviado).",
  EXPIRED_EVENT_DELETE_ERROR: "Falha ao remover evento expirado da Outbox.",
  PENDING_RECIPIENTS_UNRESOLVED: "Destinat\xE1rios pendentes n\xE3o corresponderam a nenhum e-mail reconstru\xEDdo; despachando o lote completo (at-least-once).",
  // outbox-maintenance
  EXPIRY_SWEEP_DELETED: "Varredura de expira\xE7\xE3o: eventos expirados removidos da Outbox.",
  RETENTION_PURGED: "Reten\xE7\xE3o: eventos antigos removidos da Outbox.",
  RETENTION_PURGED_NON_TERMINAL: "Reten\xE7\xE3o: eventos PENDING/SENDING antigos removidos da Outbox \u2014 investigar por que n\xE3o foram processados.",
  RETENTION_ERROR: "Erro na reten\xE7\xE3o da Outbox.",
  FAILED_PURGED: "Reten\xE7\xE3o de falhas: eventos com falha definitiva removidos da Outbox.",
  FAILED_PURGE_ERROR: "Erro na limpeza de eventos com falha definitiva da Outbox.",
  FIVE_MIN_SWEEP_PENDING_ERROR: "Varredura de 5 min: erro inesperado ao processar eventos PENDING.",
  FIVE_MIN_SWEEP_EXPIRY_ERROR: "Varredura de 5 min: erro inesperado na varredura de expira\xE7\xE3o.",
  RETENTION_CRON_ERROR: "Cron de reten\xE7\xE3o: erro inesperado."
};

// src/infra/logger/index.ts
var import_pino = __toESM(require("pino"));

// src/infra/logger/async-local-storage/index.ts
var import_node_async_hooks = require("async_hooks");
var asyncLocalStorage = new import_node_async_hooks.AsyncLocalStorage();

// src/infra/logger/index.ts
var ERROR_STACK_BREADCRUMB_LINES = 6;
function getRequestId() {
  return asyncLocalStorage.getStore()?.requestId;
}
function getUserId() {
  return asyncLocalStorage.getStore()?.userId;
}
var isDev = env.NODE_ENV === "development";
function errSerializer(err2) {
  if (!(err2 instanceof Error)) return err2;
  if (isDev) return import_pino.default.stdSerializers.err(err2);
  const error = err2;
  return {
    name: error.name,
    message: error.message,
    code: error.body?.code ?? error.code,
    type: error.type,
    failureMode: error.failureMode,
    stack: error.stack?.split("\n").slice(0, ERROR_STACK_BREADCRUMB_LINES).join("\n")
  };
}
var baseConfig = {
  level: env.LOG_LEVEL,
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      'res.headers["set-cookie"]',
      "*.password",
      "*.cpf",
      "*.token",
      "*.rawToken",
      "*.email"
    ],
    censor: "[REDACTED]"
  },
  formatters: {
    level(label) {
      return { level: label };
    }
  },
  mixin() {
    return { requestId: getRequestId(), userId: getUserId() };
  },
  serializers: {
    err: errSerializer,
    error: errSerializer,
    cause: errSerializer
  }
};
var prodStreams = [
  { level: "info", stream: process.stdout },
  { level: "error", stream: process.stderr }
];
var loggerConfig = isDev ? {
  ...baseConfig,
  transport: {
    target: "pino-pretty",
    options: {
      colorize: true,
      translateTime: "HH:MM:ss.l",
      ignore: "pid,hostname"
    }
  }
} : baseConfig;
var logger = isDev ? (0, import_pino.default)(loggerConfig) : (0, import_pino.default)(baseConfig, (0, import_pino.multistream)(prodStreams));

// src/infra/redis/connections/redis-bullMQ-connection.ts
var import_ioredis = __toESM(require("ioredis"));

// src/common/messages/constants/logs/redis.ts
var REDIS_LOGS = {
  BULLMQ_UNEXPECTED_ERROR: "Erro inesperado na conex\xE3o Redis do BullMQ",
  CACHE_UNEXPECTED_ERROR: "Erro inesperado na conex\xE3o Redis do cache",
  RATE_LIMITER_UNEXPECTED_ERROR: "Erro inesperado na conex\xE3o Redis do limitador de taxa",
  CONNECTION_DEGRADED: "Conex\xE3o Redis degradada",
  CONNECTION_STILL_DEGRADED: "Conex\xE3o Redis continua degradada",
  CONNECTION_RECOVERED: "Conex\xE3o Redis restabelecida"
};

// src/infra/redis/connections/redis-outage-logger.ts
var CONNECTIVITY_ERROR_CODES = /* @__PURE__ */ new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN"
]);
var CONNECTIVITY_ERROR_PHRASES = [
  "ECONNREFUSED",
  "CONNECTION IS CLOSED",
  "READONLY",
  "ETIMEDOUT",
  "NOAUTH",
  "COMMAND TIMED OUT",
  "STREAM ISN'T WRITEABLE"
];
function isRedisConnectivityError(error) {
  const err2 = error ?? {};
  const message = (err2.message ?? "").toUpperCase();
  const code = (err2.code ?? "").toUpperCase();
  return CONNECTIVITY_ERROR_CODES.has(code) || CONNECTIVITY_ERROR_PHRASES.some((phrase) => message.includes(phrase));
}
var RedisOutageLogger = class {
  constructor(config) {
    this.config = config;
    this.intervalMs = env.REDIS_LOG_OUTAGE_INTERVAL_MS;
  }
  config;
  intervalMs;
  outageStartedAt = null;
  lastWarnAt = 0;
  suppressedEvents = 0;
  onOutage(event, error) {
    const now = Date.now();
    if (this.outageStartedAt === null) {
      this.startOutage(now, event, error);
      return;
    }
    if (now - this.lastWarnAt >= this.intervalMs) {
      this.reportOngoingOutage(now, event, error);
      return;
    }
    this.suppressedEvents += 1;
  }
  /** The connection went from healthy to degraded: always worth one log line. */
  startOutage(now, event, error) {
    this.outageStartedAt = now;
    this.lastWarnAt = now;
    this.suppressedEvents = 0;
    logger.warn({ ...this.identity(), event, err: error }, REDIS_LOGS.CONNECTION_DEGRADED);
  }
  /**
   * Still degraded, and the quiet period has elapsed. Reports how long the
   * outage has run and how many events were swallowed meanwhile, so the rate
   * limiting never hides the scale of the problem.
   */
  reportOngoingOutage(now, event, error) {
    logger.warn(
      {
        ...this.identity(),
        event,
        err: error,
        outageDurationMs: now - (this.outageStartedAt ?? now),
        suppressedEvents: this.suppressedEvents
      },
      REDIS_LOGS.CONNECTION_STILL_DEGRADED
    );
    this.lastWarnAt = now;
    this.suppressedEvents = 0;
  }
  identity() {
    return {
      subsystem: this.config.subsystem,
      redisHost: this.config.host,
      redisPort: this.config.port
    };
  }
  onRecovery() {
    if (this.outageStartedAt === null) {
      return;
    }
    const now = Date.now();
    logger.info(
      {
        subsystem: this.config.subsystem,
        redisHost: this.config.host,
        redisPort: this.config.port,
        outageDurationMs: now - this.outageStartedAt,
        suppressedEvents: this.suppressedEvents
      },
      REDIS_LOGS.CONNECTION_RECOVERED
    );
    this.outageStartedAt = null;
    this.lastWarnAt = 0;
    this.suppressedEvents = 0;
  }
};

// src/infra/redis/connections/attach-outage-logging.ts
function attachOutageLogging(redis, subsystem, unexpectedErrorMessage) {
  const outageLogger = new RedisOutageLogger({
    subsystem,
    host: env.REDIS_HOST,
    port: env.REDIS_PORT
  });
  redis.on("ready", () => {
    outageLogger.onRecovery();
  });
  redis.on("connect", () => {
    outageLogger.onRecovery();
  });
  redis.on("close", () => {
    outageLogger.onOutage("close");
  });
  redis.on("error", (error) => {
    reportError(outageLogger, subsystem, unexpectedErrorMessage, error);
  });
}
function reportError(outageLogger, subsystem, unexpectedErrorMessage, error) {
  if (isRedisConnectivityError(error)) {
    outageLogger.onOutage("error", error);
    return;
  }
  logger.error(
    {
      subsystem,
      redisHost: env.REDIS_HOST,
      redisPort: env.REDIS_PORT,
      err: error
    },
    unexpectedErrorMessage
  );
}

// src/infra/redis/connections/redis-wire-protocol.ts
var REDIS_WIRE_PROTOCOL = 2;

// src/infra/redis/connections/redis-bullMQ-connection.ts
function createRedisBullMQConnection() {
  const redis = new import_ioredis.default({
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    password: env.REDIS_PASSWORD || void 0,
    db: env.REDIS_DB,
    protocol: REDIS_WIRE_PROTOCOL,
    maxRetriesPerRequest: null,
    // Obrigatório para BullMQ
    // === CORREÇÃO DE INFRAESTRUTURA (DOCKER) ===
    family: 4
    // Força IPv4. Resolve instabilidade de rede no Docker.
    // === CONFIGURAÇÕES DE Tentativa de Conexão ===
    /*retryStrategy: (times) => {
      return Math.min(times * 50, 2000)
    },*/
  });
  attachOutageLogging(redis, "bullmq", REDIS_LOGS.BULLMQ_UNEXPECTED_ERROR);
  return redis;
}
function attachRedisLogger(redis, context) {
  const outageLogger = new RedisOutageLogger({
    subsystem: "bullmq",
    host: env.REDIS_HOST,
    port: env.REDIS_PORT
  });
  redis.on("connect", () => {
    logger.info(`Conex\xE3o Redis (${context}) estabelecida`);
    outageLogger.onRecovery();
  });
  redis.on("ready", () => {
    logger.info(`Redis (${context}) pronto`);
    outageLogger.onRecovery();
  });
  redis.on("error", (error) => {
    if (isRedisConnectivityError(error)) {
      outageLogger.onOutage("error", error);
      return;
    }
    logger.error({ context, err: error.message }, "Instabilidade na conex\xE3o Redis");
  });
  redis.on("close", () => {
    outageLogger.onOutage("close");
  });
}

// src/infra/redis/connections/redis-cache-connection.ts
var import_ioredis2 = __toESM(require("ioredis"));
var RECONNECT_BACKOFF_STEP_MS = 50;
var RECONNECT_BACKOFF_MAX_MS = 500;
function createRedisCacheConnection() {
  const redis = new import_ioredis2.default({
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    password: env.REDIS_PASSWORD || void 0,
    db: env.REDIS_DB,
    protocol: REDIS_WIRE_PROTOCOL,
    commandTimeout: 1e3,
    connectTimeout: 2e3,
    enableOfflineQueue: true,
    maxRetriesPerRequest: 1,
    retryStrategy: (times) => Math.min(times * RECONNECT_BACKOFF_STEP_MS, RECONNECT_BACKOFF_MAX_MS)
  });
  attachOutageLogging(redis, "cache", REDIS_LOGS.CACHE_UNEXPECTED_ERROR);
  return redis;
}

// src/infra/redis/connections/redis-rate-limiter-connection.ts
var import_ioredis3 = __toESM(require("ioredis"));

// src/infra/redis/connections/redis-outbox-signal-connection.ts
var import_ioredis4 = __toESM(require("ioredis"));
var baseConfig2 = {
  host: env.REDIS_HOST,
  port: env.REDIS_PORT,
  password: env.REDIS_PASSWORD || void 0,
  db: env.REDIS_DB,
  protocol: REDIS_WIRE_PROTOCOL,
  lazyConnect: true,
  family: 4
  // force IPv4
};

// src/infra/redis/clients/clients.ts
var redisCacheInstance = null;
var redisRateLimitInstance = null;
var redisForQueueInstance = null;
var redisOutboxPublisherInstance = null;
var redisOutboxSubscriberInstance = null;
function getRedisCache() {
  redisCacheInstance ??= createRedisCacheConnection();
  return redisCacheInstance;
}
function getRedisForQueue() {
  redisForQueueInstance ??= createRedisBullMQConnection();
  return redisForQueueInstance;
}
function createWorkerConnection() {
  return createRedisBullMQConnection();
}
async function closeAllRedisConnections() {
  const targets = [
    redisCacheInstance,
    redisRateLimitInstance,
    redisForQueueInstance,
    redisOutboxPublisherInstance,
    redisOutboxSubscriberInstance
  ].filter((connection) => connection !== null);
  redisCacheInstance = null;
  redisRateLimitInstance = null;
  redisForQueueInstance = null;
  redisOutboxPublisherInstance = null;
  redisOutboxSubscriberInstance = null;
  await Promise.allSettled(
    targets.map((connection) => connection.status === "end" ? Promise.resolve() : connection.quit())
  );
}

// src/infra/outbox/queue/maintenance-queue.ts
var import_bullmq = require("bullmq");

// src/common/messages/constants/workers/workers.ts
var WORKER_CONSTANTS = {
  MAIL: {
    CONCURRENCY_LIMIT: 5,
    LOCK_DURATION_MS: 6e4,
    STALLED_INTERVAL_MS: 3e4
  },
  OUTBOX_DISPATCH: {
    CONCURRENCY_LIMIT: 5,
    LOCK_DURATION_MS: 3e4,
    STALLED_INTERVAL_MS: 3e4
  },
  OUTBOX_RECOVERY: {
    CONCURRENCY_LIMIT: 1,
    GLOBAL_CONCURRENCY_LIMIT: 1,
    LOCK_DURATION_MS: 6e4,
    STALLED_INTERVAL_MS: 3e4
  },
  MARKETING_SIGNUP: {
    LOCK_DURATION_MS: 3e4,
    STALLED_INTERVAL_MS: 3e4
  },
  MAINTENANCE: {
    CONCURRENCY_LIMIT: 1
  },
  QUEUE: {
    JOB_ATTEMPTS: 3,
    BACKOFF_TYPE: "exponential",
    BACKOFF_DELAY_MS: 1e4,
    BACKOFF_JITTER: 0.3
  },
  IDEMPOTENCY_TTL: {
    PROCESSING_SECONDS: 300,
    COMPLETED_SECONDS: 86400
  }
};

// src/infra/outbox/queue/maintenance-queue.ts
var maintenanceQueueInstance = null;
function getMaintenanceQueue() {
  if (!maintenanceQueueInstance) {
    const redisForQueue = getRedisForQueue();
    attachRedisLogger(redisForQueue, QUEUE.NAMES.MAINTENANCE);
    maintenanceQueueInstance = new import_bullmq.Queue(QUEUE.NAMES.MAINTENANCE, {
      connection: redisForQueue,
      defaultJobOptions: {
        attempts: WORKER_CONSTANTS.QUEUE.JOB_ATTEMPTS,
        backoff: {
          type: WORKER_CONSTANTS.QUEUE.BACKOFF_TYPE,
          delay: WORKER_CONSTANTS.QUEUE.BACKOFF_DELAY_MS,
          jitter: WORKER_CONSTANTS.QUEUE.BACKOFF_JITTER
        },
        removeOnComplete: true,
        removeOnFail: true
      }
    });
    maintenanceQueueInstance.on("error", (err2) => {
      logger.error({ err: err2 }, OUTBOX_LOGS.MAINTENANCE_QUEUE_ERROR);
    });
  }
  return maintenanceQueueInstance;
}
async function enqueueMaintenanceContinuation(jobName, jobId, data, delayMs, queue = getMaintenanceQueue()) {
  await queue.add(jobName, data, { jobId, delay: delayMs });
}

// src/infra/outbox/jobs/maintenance-scheduler.ts
var MAINTENANCE_SCHEDULES = [
  {
    schedulerId: QUEUE.SCHEDULER_IDS.FIVE_MIN_SWEEP,
    jobName: QUEUE.JOBS.FIVE_MIN_SWEEP,
    pattern: CRON_SCHEDULES.EVERY_FIVE_MINUTES
  },
  {
    schedulerId: QUEUE.SCHEDULER_IDS.RETENTION_PURGE,
    jobName: QUEUE.JOBS.RETENTION_PURGE,
    pattern: CRON_SCHEDULES.RETENTION_PURGE_UTC
  },
  {
    schedulerId: QUEUE.SCHEDULER_IDS.ANALYTICS_RETENTION,
    jobName: QUEUE.JOBS.ANALYTICS_RETENTION,
    pattern: CRON_SCHEDULES.ANALYTICS_RETENTION_UTC
  },
  {
    schedulerId: QUEUE.SCHEDULER_IDS.FAILED_JOBS_CLEANUP,
    jobName: QUEUE.JOBS.FAILED_JOBS_CLEANUP,
    pattern: CRON_SCHEDULES.FAILED_JOBS_CLEANUP_UTC
  }
];
async function startMaintenanceScheduler(queue = getMaintenanceQueue()) {
  if (typeof queue.removeJobScheduler === "function") {
    await queue.removeJobScheduler(QUEUE.SCHEDULER_IDS.MIDNIGHT_SCAN).catch(() => void 0);
  }
  for (const schedule of MAINTENANCE_SCHEDULES) {
    await queue.upsertJobScheduler(
      schedule.schedulerId,
      { pattern: schedule.pattern, tz: "UTC" },
      { name: schedule.jobName, data: { schedulerId: schedule.schedulerId } }
    );
  }
  logger.info(OUTBOX_LOGS.SCHEDULER_CONFIGURED);
}

// src/infra/outbox/jobs/maintenance-worker.ts
var import_bullmq2 = require("bullmq");

// src/infra/sentry/capture.ts
var import_node2 = require("@sentry/node");
function captureError(error, context = {}) {
  if (!(0, import_node2.isInitialized)()) return;
  const normalized = error instanceof Error ? error : new Error(String(error));
  (0, import_node2.withScope)((scope) => {
    const userId = getUserId();
    if (userId) {
      scope.setUser({ id: userId });
    }
    scope.setContext("runtime", { requestId: getRequestId(), ...context });
    (0, import_node2.captureException)(normalized);
  });
}

// src/infra/metrics/outbox-metrics.ts
var import_prom_client2 = require("prom-client");

// src/infra/metrics/index.ts
var import_prom_client = require("prom-client");
var registry = null;
var initialized = false;
function getRegistry() {
  if (!env.METRICS_ENABLED) return null;
  if (!initialized) {
    registry = new import_prom_client.Registry();
    (0, import_prom_client.collectDefaultMetrics)({ register: registry });
    initialized = true;
  }
  return registry;
}

// src/infra/metrics/outbox-metrics.ts
var registry2 = getRegistry();
var collectMetricsOutboxEventsDispatched = registry2 ? new import_prom_client2.Counter({
  name: "outbox_events_dispatched_total",
  help: "Events successfully enqueued to BullMQ",
  registers: [registry2]
}) : null;
var collectMetricsOutboxEventsClaimed = registry2 ? new import_prom_client2.Counter({
  name: "outbox_events_claimed_total",
  help: "Outbox CAS claim attempts by outcome (claimed | contention)",
  labelNames: ["outcome"],
  registers: [registry2]
}) : null;
var collectMetricsOutboxEventsReverted = registry2 ? new import_prom_client2.Counter({
  name: "outbox_events_reverted_total",
  help: "Dispatch failed and the event was successfully reverted to PENDING",
  registers: [registry2]
}) : null;
var collectMetricsOutboxEventsRevertFailed = registry2 ? new import_prom_client2.Counter({
  name: "outbox_events_revert_failed_total",
  help: "Dispatch failed and the revert-to-PENDING write also failed (stranded in SENDING)",
  registers: [registry2]
}) : null;
var collectMetricsOutboxEventsMarkedAsTerminalFail = registry2 ? new import_prom_client2.Counter({
  name: "outbox_events_marked_as_terminal_fail_total",
  help: "Events marked terminal FAILED after exceeding the dispatch attempts cap (poison message)",
  registers: [registry2]
}) : null;
var collectMetricsOutboxEventsExpired = registry2 ? new import_prom_client2.Counter({
  name: "outbox_events_expired_total",
  help: "Events deleted at the expiration gate before dispatch",
  registers: [registry2]
}) : null;
var collectMetricsOutboxEventsStuckSendingEventsRecovered = registry2 ? new import_prom_client2.Counter({
  name: "outbox_events_stuck_sending_events_recovered_total",
  help: "Stuck SENDING events reprocessed by the recovery loop",
  registers: [registry2]
}) : null;
var collectMetricsOutboxCronRuns = registry2 ? new import_prom_client2.Counter({
  name: "outbox_cron_runs_total",
  help: "Outbox cron executions by phase",
  labelNames: ["phase"],
  registers: [registry2]
}) : null;
var collectMetricsOutboxCronFailures = registry2 ? new import_prom_client2.Counter({
  name: "outbox_cron_failures_total",
  help: "Maintenance phase failures by phase and outcome (retrying | exhausted)",
  labelNames: ["phase", "outcome"],
  registers: [registry2]
}) : null;
var collectMetricsMaintenanceLastSuccess = registry2 ? new import_prom_client2.Gauge({
  name: "maintenance_phase_last_success_timestamp_seconds",
  help: "When each maintenance phase last finished without error",
  labelNames: ["phase"],
  registers: [registry2]
}) : null;
var collectMetricsOutboxMaintenanceDeleted = registry2 ? new import_prom_client2.Counter({
  name: "outbox_maintenance_deleted_total",
  help: "Events deleted by maintenance sweeps, by operation",
  labelNames: ["operation"],
  registers: [registry2]
}) : null;
var collectMetricsOutboxCleanupBatches = registry2 ? new import_prom_client2.Counter({
  name: "outbox_cleanup_batches_total",
  help: "Incremental cleanup batches executed by operation",
  labelNames: ["operation"],
  registers: [registry2]
}) : null;
var collectMetricsOutboxCleanupContinuations = registry2 ? new import_prom_client2.Counter({
  name: "outbox_cleanup_continuations_total",
  help: "Incremental cleanup continuation jobs scheduled by operation",
  labelNames: ["operation"],
  registers: [registry2]
}) : null;
var collectMetricsOutboxOldestPendingAge = registry2 ? new import_prom_client2.Gauge({
  name: "outbox_oldest_pending_age_seconds",
  help: "Age in seconds since the oldest valid PENDING outbox event occurred",
  registers: [registry2]
}) : null;
var collectMetricsOutboxOldestDueAge = registry2 ? new import_prom_client2.Gauge({
  name: "outbox_oldest_due_age_seconds",
  help: "Age in seconds since the oldest due PENDING outbox event became eligible",
  registers: [registry2]
}) : null;
var collectMetricsOutboxStuckSendingGauge = registry2 ? new import_prom_client2.Gauge({
  name: "outbox_stuck_sending_events",
  help: "Count of valid SENDING outbox events at or beyond the stuck threshold",
  registers: [registry2]
}) : null;
var collectMetricsOutboxRecoveryDelay = registry2 ? new import_prom_client2.Histogram({
  name: "outbox_recovery_delay_seconds",
  help: "Seconds from recovery eligibility until confirmed republish by class (pending | stuck)",
  labelNames: ["class"],
  buckets: [5, 15, 30, 60, 120, 300, 600, 1500, 3600],
  registers: [registry2]
}) : null;
var collectMetricsOutboxRecoveryCycleDuration = registry2 ? new import_prom_client2.Histogram({
  name: "outbox_recovery_cycle_duration_seconds",
  help: "Duration of each outbox recovery cycle in seconds",
  buckets: [0.1, 0.5, 1, 2, 5, 10, 20, 30],
  registers: [registry2]
}) : null;
var collectMetricsOutboxRecoveryEvents = registry2 ? new import_prom_client2.Counter({
  name: "outbox_recovery_events_total",
  help: "Outbox recovery outcomes by class and outcome",
  labelNames: ["class", "outcome"],
  registers: [registry2]
}) : null;
var collectMetricsOutboxRecoveryLastSuccess = registry2 ? new import_prom_client2.Gauge({
  name: "outbox_recovery_last_success_timestamp_seconds",
  help: "Timestamp of the last healthy outbox recovery cycle",
  registers: [registry2]
}) : null;
var collectMetricsMailChannelPaused = registry2 ? new import_prom_client2.Gauge({
  name: "mail_channel_paused",
  help: "Whether a mail delivery channel is currently paused (1 = paused, 0 = active)",
  labelNames: ["channel"],
  registers: [registry2]
}) : null;
var collectMetricsOutboxSignalPublished = registry2 ? new import_prom_client2.Counter({
  name: "outbox_signal_published_total",
  help: "Pub/Sub wakeup signals published after an outbox write (deprecated in favor of outbox_dispatch_enqueued_total)",
  registers: [registry2]
}) : null;
var collectMetricsOutboxSignalPublishFailed = registry2 ? new import_prom_client2.Counter({
  name: "outbox_signal_publish_failed_total",
  help: "Pub/Sub signal publish failures (deprecated in favor of outbox_dispatch_enqueue_failed_total)",
  registers: [registry2]
}) : null;
var collectMetricsOutboxDispatchEnqueued = registry2 ? new import_prom_client2.Counter({
  name: "outbox_dispatch_enqueued_total",
  help: "Events successfully enqueued to outbox-dispatch queue",
  registers: [registry2]
}) : null;
var collectMetricsOutboxDispatchEnqueueFailed = registry2 ? new import_prom_client2.Counter({
  name: "outbox_dispatch_enqueue_failed_total",
  help: "Failures enqueuing event to outbox-dispatch queue (Redis down)",
  registers: [registry2]
}) : null;

// src/common/messages/constants/analytics/analytics.ts
var ANALYTICS_CONSTANTS = {
  LOCK_KEYS: {
    ANALYTICS_RETENTION: "lock:analytics-retention"
  },
  LOCK_TTL_MS: {
    DEFAULT: 1e4
  },
  RETENTION: {
    /**
     * One batch per statement, with the lock renewed between batches.
     *
     * A `DELETE` without a bound would take one lock over months of backlog and
     * hold the table for the length of it. The sweep loops until a pass deletes
     * nothing, so a large backlog drains over several passes instead of one long
     * outage.
     */
    BATCH_SIZE: 1e3,
    /** Ceiling on batches per run, so one night's sweep cannot run unbounded. */
    MAX_BATCHES_PER_RUN: 100
  }
};
var ANALYTICS_LOGS = {
  RETENTION_ERROR: "Falha na varredura de reten\xE7\xE3o de analytics",
  RETENTION_DONE: "Varredura de reten\xE7\xE3o de analytics conclu\xEDda"
};

// src/infra/redis/connections/log-worker-errors.ts
function logWorkerErrors(worker2, name) {
  worker2.on("error", (err2) => {
    if (isRedisConnectivityError(err2)) return;
    logger.error({ err: err2, worker: name }, "Erro interno do worker");
    captureError(err2, { worker: name });
  });
}

// src/infra/outbox/jobs/maintenance-worker.ts
function parseIsoDate(iso) {
  if (!iso) return void 0;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? void 0 : parsed;
}
function continuationOptsFromJob(job) {
  const data = job.data;
  return {
    cutoff: parseIsoDate(data?.cutoffIso),
    roundId: data?.roundId,
    sequence: data?.sequence
  };
}
function fiveMinSweepPhases({ maintenance, marketing: marketing2 }) {
  const phases = [
    {
      name: "five_min_sweep",
      run: () => maintenance.sweepExpiredEvents(),
      errorMessage: OUTBOX_LOGS.FIVE_MIN_SWEEP_EXPIRY_ERROR
    }
  ];
  if (marketing2) {
    phases.push({
      name: "marketing_recovery",
      run: () => marketing2.sweep(),
      errorMessage: "Falha na recupera\xE7\xE3o de inscri\xE7\xF5es de marketing",
      sentryContext: { phase: "marketing_recovery" }
    });
  }
  return phases;
}
function retentionPurgePhases({ maintenance, loginData, marketing: marketing2 }) {
  const phases = [
    {
      name: "retention_purge",
      run: () => maintenance.purgeOldEvents(),
      errorMessage: OUTBOX_LOGS.RETENTION_CRON_ERROR
    },
    {
      name: "login_records_purge",
      run: () => loginData.eraseOldLoginRecords(),
      errorMessage: "Falha ao apagar registros de login antigos"
    },
    {
      name: "reset_links_cleanup",
      run: () => loginData.clearExpiredResetLinks(),
      errorMessage: "Falha ao apagar links de redefini\xE7\xE3o de senha vencidos"
    }
  ];
  if (marketing2) {
    phases.push({
      name: "marketing_erase_finished",
      run: () => marketing2.eraseFinished(),
      errorMessage: "Falha ao apagar inscri\xE7\xF5es de marketing finalizadas"
    });
  }
  return phases;
}
function analyticsRetentionPhases({ analyticsRetention }) {
  return [
    {
      name: "analytics_retention",
      run: () => analyticsRetention.purgeExpiredData(),
      errorMessage: ANALYTICS_LOGS.RETENTION_ERROR
    }
  ];
}
function failedJobsCleanupPhases({ maintenance }) {
  return [
    {
      name: "failed_jobs_cleanup",
      run: (job) => maintenance.purgeFailedEvents(void 0, continuationOptsFromJob(job)),
      errorMessage: OUTBOX_LOGS.FAILED_PURGE_ERROR
    }
  ];
}
function expiryContinuationPhases({ maintenance }) {
  return [
    {
      name: "five_min_sweep",
      run: (job) => maintenance.sweepExpiredEvents(continuationOptsFromJob(job)),
      errorMessage: OUTBOX_LOGS.FIVE_MIN_SWEEP_EXPIRY_ERROR
    }
  ];
}
var PHASE_BUILDERS = /* @__PURE__ */ new Map([
  [QUEUE.JOBS.FIVE_MIN_SWEEP, fiveMinSweepPhases],
  [QUEUE.JOBS.RETENTION_PURGE, retentionPurgePhases],
  [QUEUE.JOBS.ANALYTICS_RETENTION, analyticsRetentionPhases],
  [QUEUE.JOBS.FAILED_JOBS_CLEANUP, failedJobsCleanupPhases],
  [QUEUE.JOBS.FAILED_JOBS_CONTINUATION, failedJobsCleanupPhases],
  [QUEUE.JOBS.EXPIRY_SWEEP_CONTINUATION, expiryContinuationPhases]
]);
function markFinished({ name }) {
  collectMetricsMaintenanceLastSuccess?.set({ phase: name }, Date.now() / 1e3);
}
function phasesFor(jobName, deps) {
  return PHASE_BUILDERS.get(jobName)?.(deps) ?? [];
}
function isFinalAttempt(job) {
  return job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
}
function isCleanupRunResult(value) {
  return typeof value === "object" && value !== null && "acquired" in value && "completed" in value;
}
function shouldMarkComplete(result) {
  if (!isCleanupRunResult(result)) return true;
  return result.acquired && result.completed;
}
async function runPhase(phase, job) {
  collectMetricsOutboxCronRuns?.inc({ phase: phase.name });
  try {
    const result = await phase.run(job);
    if (shouldMarkComplete(result)) {
      markFinished(phase);
    }
    if (phase.onSuccess) {
      logger.info(phase.onSuccess);
    }
    return null;
  } catch (error) {
    reportPhaseFailure(phase, job, error);
    return { error };
  }
}
function reportPhaseFailure(phase, job, error) {
  if (!isFinalAttempt(job)) {
    collectMetricsOutboxCronFailures?.inc({ phase: phase.name, outcome: "retrying" });
    logger.warn({ error, phase: phase.name, attempt: job.attemptsMade + 1 }, OUTBOX_LOGS.MAINTENANCE_PHASE_RETRYING);
    return;
  }
  collectMetricsOutboxCronFailures?.inc({ phase: phase.name, outcome: "exhausted" });
  logger.error({ error }, phase.errorMessage);
  if (phase.sentryContext) {
    captureError(error, phase.sentryContext);
  } else {
    captureError(error);
  }
}
async function runAllPhases(phases, job) {
  const failures = [];
  for (const phase of phases) {
    const outcome = await runPhase(phase, job);
    if (outcome) failures.push(outcome.error);
  }
  return failures;
}
function asThrowable(failures) {
  if (failures.length === 1 && failures[0] instanceof Error) {
    return failures[0];
  }
  return new AggregateError(failures, OUTBOX_LOGS.MAINTENANCE_PHASE_RETRYING);
}
function createMaintenanceJobProcessor(deps) {
  return async (job) => {
    const phases = phasesFor(job.name, deps);
    if (phases.length === 0) {
      logger.warn({ jobName: job.name, jobId: job.id }, OUTBOX_LOGS.MAINTENANCE_JOB_UNKNOWN);
      return;
    }
    const failures = await runAllPhases(phases, job);
    if (failures.length > 0 && !isFinalAttempt(job)) {
      throw asThrowable(failures);
    }
  };
}
function startMaintenanceWorker(deps) {
  const workerConnection = createWorkerConnection();
  attachRedisLogger(workerConnection, "MaintenanceWorker");
  const worker2 = new import_bullmq2.Worker(QUEUE.NAMES.MAINTENANCE, createMaintenanceJobProcessor(deps), {
    connection: workerConnection,
    concurrency: WORKER_CONSTANTS.MAINTENANCE.CONCURRENCY_LIMIT
  });
  logWorkerErrors(worker2, "MaintenanceWorker");
  logger.info(OUTBOX_LOGS.MAINTENANCE_WORKER_STARTED);
  return worker2;
}

// src/common/messages/constants/outbox/outbox.ts
var OUTBOX_CONSTANTS = {
  LOCK_KEYS: {
    OUTBOX_PROCESSOR: "lock:outbox-processor",
    OUTBOX_RECOVERY: "lock:outbox-recovery",
    OUTBOX_EXPIRY_SWEEP: "lock:outbox-expiry-sweep",
    OUTBOX_RETENTION: "lock:outbox-retention",
    OUTBOX_FAILED_PURGE: "lock:outbox-failed-purge",
    OUTBOX_RECOVERY_ADMISSION: "outbox:recovery:admission",
    OUTBOX_RECOVERY_PENDING_CURSOR: "outbox:recovery:cursor:pending",
    OUTBOX_RECOVERY_STUCK_CURSOR: "outbox:recovery:cursor:stuck"
  },
  LOCK_TTL_MS: {
    DEFAULT: 1e4,
    CLEANUP: 3e4
  },
  THRESHOLDS: {
    /**
     * Limiar após o qual um SENDING sem resultado entra na investigação de abandono (5 min).
     * Como a recuperação sempre consulta o job vivo na Mail Queue antes de reivindicar,
     * 5 min evita falso positivo enquanto recupera tokens de 30 min com ~25 min úteis.
     */
    STUCK_SENDING_MS: 3e5,
    PENDING_MIN_AGE_MS: 6e4,
    PENDING_FETCH_LIMIT: 50,
    STUCK_FETCH_LIMIT: 50,
    MAX_DISPATCH_ATTEMPTS: 5
  },
  RECOVERY: {
    EVERY_MS: 3e4,
    PENDING_LIMIT: 10,
    STUCK_LIMIT: 10,
    INSPECT_LIMIT_PER_CLASS: 50,
    ADMISSION_SPACING_MS: 1500,
    PRESSURE_RECHECK_EVERY: 5,
    CYCLE_BUDGET_MS: 27e3,
    JITTER: 0.3,
    RETRY_BASE_DELAYS_MS: [6e4, 3e5, 9e5, 36e5]
  },
  RETENTION: {
    /** Prazo de auditoria de eventos válidos antigos (não deleta PENDING/SENDING por idade). */
    DAYS: 14,
    /** Eventos FAILED com pelo menos N dias completos desde failedAt podem ser expurgados. */
    FAILED_DAYS: 7,
    BATCH_SIZE: 500,
    PAUSE_MS: 250,
    PAUSE_JITTER: 0.3,
    BUDGET_MS: 6e4,
    CONTINUATION_DELAY_MS: 3e4
  }
};

// src/infra/outbox/queue/outbox-recovery-queue.ts
var import_bullmq3 = require("bullmq");
var outboxRecoveryQueueInstance = null;
function getOutboxRecoveryQueue() {
  if (!outboxRecoveryQueueInstance) {
    const redisForQueue = getRedisForQueue();
    attachRedisLogger(redisForQueue, QUEUE.NAMES.OUTBOX_RECOVERY);
    outboxRecoveryQueueInstance = new import_bullmq3.Queue(QUEUE.NAMES.OUTBOX_RECOVERY, {
      connection: redisForQueue,
      defaultJobOptions: {
        attempts: WORKER_CONSTANTS.QUEUE.JOB_ATTEMPTS,
        backoff: {
          type: WORKER_CONSTANTS.QUEUE.BACKOFF_TYPE,
          delay: WORKER_CONSTANTS.QUEUE.BACKOFF_DELAY_MS,
          jitter: OUTBOX_CONSTANTS.RECOVERY.JITTER
        },
        removeOnComplete: true,
        removeOnFail: true
      }
    });
    outboxRecoveryQueueInstance.on("error", (err2) => {
      logger.error({ err: err2 }, "Erro interno na fila outbox-recovery-queue");
    });
  }
  return outboxRecoveryQueueInstance;
}
async function closeOutboxRecoveryQueue() {
  if (outboxRecoveryQueueInstance) {
    const queue = outboxRecoveryQueueInstance;
    outboxRecoveryQueueInstance = null;
    await queue.close();
  }
}

// src/infra/outbox/jobs/outbox-recovery-scheduler.ts
async function startOutboxRecoveryScheduler(queue = getOutboxRecoveryQueue()) {
  await queue.setGlobalConcurrency(WORKER_CONSTANTS.OUTBOX_RECOVERY.GLOBAL_CONCURRENCY_LIMIT);
  await queue.upsertJobScheduler(
    QUEUE.SCHEDULER_IDS.OUTBOX_RECOVERY,
    { every: OUTBOX_CONSTANTS.RECOVERY.EVERY_MS },
    {
      name: QUEUE.JOBS.OUTBOX_RECOVERY,
      data: {},
      opts: {
        attempts: WORKER_CONSTANTS.QUEUE.JOB_ATTEMPTS,
        backoff: {
          type: WORKER_CONSTANTS.QUEUE.BACKOFF_TYPE,
          delay: WORKER_CONSTANTS.QUEUE.BACKOFF_DELAY_MS,
          jitter: OUTBOX_CONSTANTS.RECOVERY.JITTER
        },
        removeOnComplete: true,
        removeOnFail: true
      }
    }
  );
  logger.info("Agendador dedicado de recupera\xE7\xE3o da Outbox configurado (30s, concorr\xEAncia global 1).");
}

// src/infra/outbox/workers/outbox-recovery-worker.ts
var import_bullmq6 = require("bullmq");

// src/common/messages/constants/redis/redis.ts
var REDIS_CONSTANTS = {
  CHANNELS: {
    OUTBOX_SIGNAL: "outbox-signal"
  },
  KEYS: {
    IDEMPOTENCY_EMAIL_PREFIX: "idempotency:email:",
    RATE_LIMIT_PREFIX: "ratelimit:v1:"
  }
};

// src/infra/mail/queue/mail-queue.ts
var import_bullmq4 = require("bullmq");

// src/common/messages/constants/logs/worker.ts
var WORKER_LOGS = {
  BATCH_ALREADY_SENT: "Lote j\xE1 enviado anteriormente. Limpando DB e abortando duplicata.",
  BULLMQ_NETWORK_GLITCH: "Falha de rede interna do BullMQ ap\xF3s processamento. Ignorando.",
  GENERIC_WORKER_FAILURE: "Falha gen\xE9rica n\xE3o mapeada no worker",
  MAIL_QUEUE_ERROR: "Erro na MailQueue (Producer)",
  OUTBOX_DISPATCH_QUEUE_ERROR: "Erro na OutboxDispatchQueue (Producer)",
  OUTBOX_REVERTED_AFTER_FINAL_FAILURE: "Job falhou definitivamente no BullMQ. Evento revertido para PENDING para nova tentativa de despacho.",
  OUTBOX_REVERT_AFTER_FINAL_FAILURE_ERROR: "Falha ao reverter evento para PENDING ap\xF3s falha definitiva do job (linha possivelmente j\xE1 removida).",
  FAILURE_HANDLER_ERROR: "Erro inesperado no tratamento de falha de job do worker.",
  EXPIRED_JOB_SKIPPED: "Job com evento expirado: e-mail n\xE3o ser\xE1 enviado; removendo a linha da Outbox.",
  PARTIAL_BATCH_FAILURE: "Falha parcial no lote de e-mails \u2014 alguns foram enviados; apenas os destinat\xE1rios pendentes ser\xE3o re-tentados.",
  PENDING_RECIPIENTS_UPDATE_FAILED: "Falha ao persistir destinat\xE1rios pendentes no banco ap\xF3s envio parcial; o lote completo ser\xE1 re-tentado.",
  JOB_DATA_UPDATE_FAILED: "Falha ao atualizar o payload do job no BullMQ ap\xF3s envio parcial; a re-tentativa interna usar\xE1 o lote completo."
};

// src/infra/mail/queue/mail-queue.ts
var mailQueueInstance = null;
function getMailQueue() {
  if (!mailQueueInstance) {
    const redisForQueue = getRedisForQueue();
    attachRedisLogger(redisForQueue, QUEUE.NAMES.MAIL);
    mailQueueInstance = new import_bullmq4.Queue(QUEUE.NAMES.MAIL, {
      connection: redisForQueue,
      defaultJobOptions: {
        attempts: WORKER_CONSTANTS.QUEUE.JOB_ATTEMPTS,
        backoff: {
          type: WORKER_CONSTANTS.QUEUE.BACKOFF_TYPE,
          delay: WORKER_CONSTANTS.QUEUE.BACKOFF_DELAY_MS,
          jitter: WORKER_CONSTANTS.QUEUE.BACKOFF_JITTER
        },
        // A job carries the event's id and the whole message. Kept after it ended, it would
        // make BullMQ ignore every later dispatch of that event (MAIL-01) and hold personal
        // data: Postgres keeps the events that failed for good.
        removeOnComplete: true,
        removeOnFail: true
      }
    });
    mailQueueInstance.on("error", (err2) => {
      logger.error({ err: err2 }, WORKER_LOGS.MAIL_QUEUE_ERROR);
    });
  }
  return mailQueueInstance;
}

// src/infra/outbox/queue/outbox-dispatch-queue.ts
var import_bullmq5 = require("bullmq");
var outboxDispatchQueueInstance = null;
function getOutboxDispatchQueue() {
  if (!outboxDispatchQueueInstance) {
    const redisForQueue = getRedisForQueue();
    attachRedisLogger(redisForQueue, QUEUE.NAMES.OUTBOX_DISPATCH);
    outboxDispatchQueueInstance = new import_bullmq5.Queue(QUEUE.NAMES.OUTBOX_DISPATCH, {
      connection: redisForQueue,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: "exponential",
          delay: 5e3
        },
        removeOnComplete: true,
        removeOnFail: true
      }
    });
    outboxDispatchQueueInstance.on("error", (err2) => {
      logger.error({ err: err2 }, WORKER_LOGS.OUTBOX_DISPATCH_QUEUE_ERROR);
    });
  }
  return outboxDispatchQueueInstance;
}
async function closeOutboxDispatchQueue() {
  if (outboxDispatchQueueInstance) {
    const queue = outboxDispatchQueueInstance;
    outboxDispatchQueueInstance = null;
    await queue.close();
  }
}

// src/infra/database/prisma/index.ts
var import_client = require("@prisma/client");

// src/infra/database/prisma/helpers/configuration.ts
var import_adapter_pg = require("@prisma/adapter-pg");
var import_pg = require("pg");
var pool = new import_pg.Pool({
  connectionString: env.DATABASE_URL_LOCAL || env.DATABASE_URL,
  max: env.DB_POOL_MAX,
  min: env.DB_POOL_MIN,
  connectionTimeoutMillis: env.DB_CONNECTION_TIMEOUT,
  query_timeout: env.DB_QUERY_TIMEOUT,
  idleTimeoutMillis: env.DB_IDLE_TIMEOUT
});
var adapter = new import_adapter_pg.PrismaPg(pool);

// src/infra/database/prisma/index.ts
var prisma = new import_client.PrismaClient({
  adapter,
  log: env.LOG_LEVEL === "debug" ? ["query", "info", "warn", "error"] : []
});

// src/common/utils/result.ts
var ok = (value) => ({
  success: true,
  value
});
var err = (error) => ({
  success: false,
  error
});
function isErr(result) {
  return !result.success;
}

// src/common/errors/app-error.ts
var AppError = class extends Error {
  type;
  body;
  /**
   * Machine-readable routing hint used by resilient fallback chains and cache
   * managers.  Subclasses that participate in fallback/caching declare their
   * own failure mode once; callers never need `instanceof` to branch on it.
   */
  failureMode;
  /**
   * Self-describing observability tag, parallel to `failureMode` but for metric
   * labels. Subclasses declare their own reason once; consumers read it without
   * `instanceof`. See {@link TelemetryReason}.
   */
  telemetryReason;
  /**
   * @param detail         – the error descriptor (code + message + optional extras)
   * @param type           – the HTTP-level error type
   * @param failureMode    – optional routing failure mode (RETRYABLE | NOT_FOUND)
   * @param telemetryReason – optional observability reason for metric labels
   */
  constructor(detail, type, failureMode, telemetryReason) {
    super(detail.message);
    this.name = this.constructor.name;
    this.type = type;
    this.failureMode = failureMode;
    this.telemetryReason = telemetryReason;
    this.body = {
      code: detail.code,
      message: detail.message,
      ...detail.issues && { issues: detail.issues }
    };
    Error.captureStackTrace(this, this.constructor);
    Object.setPrototypeOf(this, new.target.prototype);
  }
};

// src/common/errors/infrastructure-error.ts
var InfrastructureError = class extends AppError {
  originalError;
  constructor(detail, originalError, type = "INTERNAL_SERVER_ERROR" /* INTERNAL_SERVER_ERROR */, failureMode, telemetryReason) {
    super(detail, type, failureMode, telemetryReason);
    this.originalError = originalError;
    if (originalError) {
      this.cause = originalError;
    }
  }
};

// src/common/messages/errors/infrastructure.ts
var INFRA_ERRORS = {
  SERVICE_BUSY: {
    code: "SERVICE_BUSY",
    message: "Servi\xE7o temporariamente indispon\xEDvel devido ao limite de requisi\xE7\xF5es."
  },
  PROVIDER_FAILURE: {
    code: "PROVIDER_FAILURE",
    message: "Falha de sistema ao processar dados no provedor de servi\xE7os externos."
  },
  DATABASE_QUERY_FAILURE: {
    code: "DATABASE_QUERY_FAILURE",
    message: "Falha de sistema ao processar consulta no banco de dados."
  },
  DEADLINE_EXCEEDED: {
    code: "DEADLINE_EXCEEDED",
    message: "O tempo limite total da requisi\xE7\xE3o foi atingido antes da conclus\xE3o da opera\xE7\xE3o."
  },
  CIRCUIT_OPEN: {
    code: "CIRCUIT_OPEN",
    message: "Provedor externo temporariamente suspenso ap\xF3s falhas repetidas."
  },
  SERVICE_OVERLOAD: {
    code: "SERVICE_OVERLOAD",
    message: "N\xFAmero de requisi\xE7\xF5es simult\xE2neas excedeu o limite de maxPendingFetches na mem\xF3ria cache do Redis."
  }
};

// src/common/errors/infrastructure/database-query-error.ts
var DatabaseQueryError = class extends InfrastructureError {
  constructor(originalError) {
    super(INFRA_ERRORS.DATABASE_QUERY_FAILURE, originalError, "INTERNAL_SERVER_ERROR" /* INTERNAL_SERVER_ERROR */);
    this.name = "DatabaseQueryError";
  }
};

// src/infra/mail/repositories/prisma-mail-channel-control.repository.ts
function mapPrismaChannelState(channel, row, now) {
  if (!row) {
    return { channel, paused: false, pausedUntil: null, pauseReason: null, consecutiveFailures: 0 };
  }
  const paused = row.pausedUntil !== null && row.pausedUntil.getTime() > now.getTime();
  return {
    channel,
    paused,
    pausedUntil: paused ? row.pausedUntil : null,
    pauseReason: paused ? row.pauseReason : null,
    consecutiveFailures: row.consecutiveFailures
  };
}
var PrismaMailChannelControlRepository = class {
  async getChannelState(channel, now = /* @__PURE__ */ new Date()) {
    try {
      const row = await prisma.mailChannelControl.findUnique({ where: { channel } });
      return ok(mapPrismaChannelState(channel, row, now));
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
  async pauseChannel(channel, pausedUntil, reason) {
    try {
      await prisma.mailChannelControl.upsert({
        where: { channel },
        create: { channel, pausedUntil, pauseReason: reason, consecutiveFailures: 1 },
        update: {
          pausedUntil,
          pauseReason: reason,
          consecutiveFailures: { increment: 1 }
        }
      });
      return ok(void 0);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
  async recordSuccess(channel) {
    try {
      await prisma.mailChannelControl.upsert({
        where: { channel },
        create: { channel, pausedUntil: null, pauseReason: null, consecutiveFailures: 0 },
        update: { pausedUntil: null, pauseReason: null, consecutiveFailures: 0 }
      });
      return ok(void 0);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
};

// src/infra/outbox/interfaces/outbox-event-input.ts
var OUTBOX_EVENT_TYPES = {
  FORM_SUBMISSION_CREATED: "FormSubmissionCreated",
  CHURCH_SEARCH_LEAD_CREATED: "ChurchSearchLeadCreated",
  // The name of an outbox EVENT TYPE, not a credential — the heuristic pairs
  // the word "password" with a string literal on the same line. The real reset
  // token lives only in the transient payload below.
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords
  PASSWORD_RESET_REQUESTED: "PasswordResetRequested"
};

// src/infra/outbox/jobs/outbox-recovery-backpressure.ts
var ZERO_BUDGET = { pendingMax: 0, stuckMax: 0, priorityOnly: false, maxTotal: 0 };
function tierFromCount(waitingCount) {
  if (waitingCount <= 50) return 0;
  if (waitingCount <= 100) return 1;
  if (waitingCount <= 200) return 2;
  return 3;
}
function tierFromAge(oldestReadyAgeMs) {
  if (oldestReadyAgeMs <= 3e4) return 0;
  if (oldestReadyAgeMs <= 6e4) return 1;
  if (oldestReadyAgeMs <= 12e4) return 2;
  return 3;
}
var TIER_BUDGETS = [
  {
    pendingMax: OUTBOX_CONSTANTS.RECOVERY.PENDING_LIMIT,
    stuckMax: OUTBOX_CONSTANTS.RECOVERY.STUCK_LIMIT,
    priorityOnly: false,
    maxTotal: OUTBOX_CONSTANTS.RECOVERY.PENDING_LIMIT + OUTBOX_CONSTANTS.RECOVERY.STUCK_LIMIT
  },
  { pendingMax: 5, stuckMax: 5, priorityOnly: false, maxTotal: 10 },
  { pendingMax: 2, stuckMax: 2, priorityOnly: true, maxTotal: 2 },
  { pendingMax: 1, stuckMax: 1, priorityOnly: true, maxTotal: 1 }
];
function computeRecoveryBudget(snapshot) {
  if (!snapshot.healthy || snapshot.isPaused) return ZERO_BUDGET;
  const tier = Math.max(tierFromCount(snapshot.waitingCount), tierFromAge(snapshot.oldestReadyAgeMs));
  return TIER_BUDGETS[tier] ?? ZERO_BUDGET;
}

// src/infra/mail/http-mail-helpers.ts
var HTTP_PERMANENT_CLIENT_MIN = 400;
var HTTP_PERMANENT_CLIENT_MAX = 500;
var HTTP_PAYMENT_REQUIRED = 402;
var HTTP_REQUEST_TIMEOUT = 408;
var HTTP_TOO_MANY_REQUESTS = 429;
var PERMANENT_SMTP_EQUIVALENT_CODE = 550;
var QUOTA_DETAIL_PATTERN = /quota|credit|daily|limit_reached|not_enough_credits/i;
function sanitizeMailSubject(subject) {
  return subject.replaceAll("\r", " ").replaceAll("\n", " ").trim();
}
function isPermanentHttpStatus(status) {
  return status >= HTTP_PERMANENT_CLIENT_MIN && status < HTTP_PERMANENT_CLIENT_MAX && status !== HTTP_PAYMENT_REQUIRED && status !== HTTP_REQUEST_TIMEOUT && status !== HTTP_TOO_MANY_REQUESTS;
}
function isPermanentMailHttpError(error) {
  if (typeof error !== "object" || error === null) return false;
  const code = error.responseCode;
  return typeof code === "number" && code >= 500 && code < 600;
}
function unwrapErrorCandidate(error) {
  return typeof error === "object" && error !== null ? error : null;
}
function isQuotaHttpResponse(status, detail) {
  if (status === HTTP_PAYMENT_REQUIRED) return true;
  return status === HTTP_TOO_MANY_REQUESTS && QUOTA_DETAIL_PATTERN.test(detail);
}
function isProviderQuotaError(error) {
  const candidate = unwrapErrorCandidate(error);
  if (!candidate) return false;
  if (candidate.isQuotaExceeded === true) return true;
  return isProviderQuotaError(candidate.cause) || isProviderQuotaError(candidate.originalError);
}
function extractRetryAfterMs(error) {
  const candidate = unwrapErrorCandidate(error);
  if (!candidate) return void 0;
  if (typeof candidate.retryAfterMs === "number" && candidate.retryAfterMs > 0) return candidate.retryAfterMs;
  return extractRetryAfterMs(candidate.cause) ?? extractRetryAfterMs(candidate.originalError);
}
function createPermanentMailError(message) {
  const error = new Error(message);
  error.responseCode = PERMANENT_SMTP_EQUIVALENT_CODE;
  return error;
}
function parseRetryAfterMs(headerValue2) {
  if (!headerValue2) return void 0;
  const trimmed2 = headerValue2.trim();
  if (/^\d+$/.test(trimmed2)) {
    const seconds = Number(trimmed2);
    return seconds > 0 ? seconds * 1e3 : void 0;
  }
  const dateMs = Date.parse(trimmed2);
  if (Number.isNaN(dateMs)) return void 0;
  const delta = dateMs - Date.now();
  return delta > 0 ? delta : void 0;
}
async function readHttpErrorDetail(response) {
  try {
    const data = await response.json();
    if (typeof data.message === "string") return data.message;
    if (typeof data.code === "string") return data.code;
    return "";
  } catch {
    return "";
  }
}
async function buildHttpDispatchError(providerName, response) {
  const detail = await readHttpErrorDetail(response);
  const suffix = detail ? `: ${detail}` : "";
  const error = new Error(`${providerName} HTTP ${response.status}${suffix}`);
  error.statusCode = response.status;
  if (isPermanentHttpStatus(response.status)) {
    error.responseCode = PERMANENT_SMTP_EQUIVALENT_CODE;
  }
  if (isQuotaHttpResponse(response.status, detail)) {
    error.isQuotaExceeded = true;
  }
  const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
  if (retryAfterMs !== void 0) {
    error.retryAfterMs = retryAfterMs;
  }
  return error;
}
async function buildHttpSentMessageInfo(providerName, response, from, to) {
  let messageId = "";
  try {
    const data = await response.json();
    if (typeof data.messageId === "string") messageId = data.messageId;
  } catch {
  }
  return {
    messageId,
    envelope: { from, to: [to] },
    accepted: [to],
    rejected: [],
    pending: [],
    response: `${response.status} ${providerName}`,
    envelopeTime: 0,
    messageTime: 0,
    messageSize: 0
  };
}

// src/infra/outbox/policies/outbox-retry-policy.ts
var OUTBOX_ERROR_CODES = {
  PROVIDER_PERMANENT: "PROVIDER_PERMANENT",
  TRANSIENT_EXHAUSTED: "TRANSIENT_EXHAUSTED",
  TRANSIENT_RETRY: "TRANSIENT_RETRY",
  ENQUEUE_FAILED: "ENQUEUE_FAILED",
  BREVO_QUOTA_EXCEEDED: "BREVO_QUOTA_EXCEEDED",
  SUPPRESSED: "SUPPRESSED",
  PAYLOAD_INVALID: "PAYLOAD_INVALID"
};
var JITTER_FACTOR = 0.3;
var MIN_QUOTA_PAUSE_MS = 15 * 6e4;
var NEXT_DAY_BUFFER_MS = 5 * 6e4;
function computeOutboxNextAttemptAt(completedAttempts, now = /* @__PURE__ */ new Date(), randomFn = Math.random) {
  const delays = OUTBOX_CONSTANTS.RECOVERY.RETRY_BASE_DELAYS_MS;
  if (completedAttempts < 1) return now;
  if (completedAttempts > delays.length) return null;
  const baseMs = delays[completedAttempts - 1];
  const u = Math.min(1, Math.max(0, randomFn()));
  const jitteredMs = Math.round(baseMs * (1 - JITTER_FACTOR * u));
  return new Date(now.getTime() + jitteredMs);
}
function computeQuotaResumeAt(now = /* @__PURE__ */ new Date(), retryAfterMs) {
  if (retryAfterMs !== void 0 && retryAfterMs > 0) {
    return new Date(now.getTime() + retryAfterMs);
  }
  const nextUtcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0);
  const target = nextUtcMidnight + NEXT_DAY_BUFFER_MS;
  return new Date(Math.max(target, now.getTime() + MIN_QUOTA_PAUSE_MS));
}

// src/infra/mail/workers/mail-batch-outcome.ts
function resolveRecipientKey(email) {
  return email.recipientKey ?? email.to;
}
function resolveMailChannel(email) {
  return email.channel ?? "brevo";
}
function classifySendFailure(email, error, isPermanent, now = /* @__PURE__ */ new Date()) {
  const recipientKey = resolveRecipientKey(email);
  const channel = resolveMailChannel(email);
  if (isProviderQuotaError(error)) {
    const resumeAt = computeQuotaResumeAt(now, extractRetryAfterMs(error));
    return { email, recipientKey, channel, kind: "quota_paused", error, resumeAt };
  }
  if (isPermanent(error)) {
    return { email, recipientKey, channel, kind: "permanent", error };
  }
  return { email, recipientKey, channel, kind: "transient", error };
}
function pickEarlierResume(current, candidate) {
  if (!candidate) return current;
  return !current || candidate < current ? candidate : current;
}
function partitionBatchAttempts(attempts) {
  const succeeded = [];
  const quotaPaused = [];
  const permanent = [];
  const transient = [];
  let earliestResumeAt = null;
  const bucketByKind = {
    sent: succeeded,
    skipped: succeeded,
    quota_paused: quotaPaused,
    permanent,
    transient
  };
  for (const item of attempts) {
    bucketByKind[item.kind].push(item);
    if (item.kind === "quota_paused") {
      earliestResumeAt = pickEarlierResume(earliestResumeAt, item.resumeAt);
    }
  }
  return { succeeded, quotaPaused, permanent, transient, earliestResumeAt };
}
async function deleteEventSafely(repo, publicId, dispatchVersion) {
  if (dispatchVersion !== void 0 && repo.deleteByVersion) {
    return repo.deleteByVersion(publicId, dispatchVersion);
  }
  return repo.delete(publicId);
}
async function markTerminalFailedSafely(repo, params, fallbackStatus) {
  if (repo.markTerminalFailed) {
    return repo.markTerminalFailed({
      publicId: params.publicId,
      expectedVersion: params.dispatchVersion,
      fromStatus: params.fromStatus,
      lastErrorCode: params.lastErrorCode,
      permanentRecipientKeys: params.permanentRecipientKeys,
      pendingRecipients: params.pendingRecipients
    });
  }
  return repo.updateStatus(params.publicId, fallbackStatus);
}
async function revertToPendingSafely(repo, params, fallbackStatus) {
  if (params.dispatchVersion !== void 0 && repo.revertSendingToPending) {
    return repo.revertSendingToPending({
      ...params,
      expectedVersion: params.dispatchVersion,
      lastErrorCode: params.lastErrorCode ?? OUTBOX_ERROR_CODES.TRANSIENT_RETRY
    });
  }
  const result = await repo.updateStatus(params.publicId, fallbackStatus);
  if (isErr(result) || params.pendingRecipients === void 0) return result;
  return repo.updatePendingRecipients(params.publicId, params.pendingRecipients);
}

// src/infra/outbox/jobs/outbox-recovery.ts
function isBrevoOnlyEvent(event) {
  if (event.type === OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED) return true;
  if (event.type === OUTBOX_EVENT_TYPES.CHURCH_SEARCH_LEAD_CREATED) return false;
  return event.pendingRecipients.length > 0 && event.pendingRecipients.every((k) => k === "user");
}
function eligibilityTimeMs(event, cls) {
  if (cls === "stuck" && event.sendingAt) {
    return event.sendingAt.getTime() + OUTBOX_CONSTANTS.THRESHOLDS.STUCK_SENDING_MS;
  }
  const minPending = event.occurredAt.getTime() + OUTBOX_CONSTANTS.THRESHOLDS.PENDING_MIN_AGE_MS;
  return Math.max(minPending, event.nextAttemptAt?.getTime() ?? 0);
}
function ageSeconds(now, timestamp) {
  return timestamp ? Math.max(0, (now.getTime() - timestamp.getTime()) / 1e3) : 0;
}
var OutboxRecoveryService = class {
  constructor(deps) {
    this.deps = deps;
    this.nowFn = deps.now ?? (() => /* @__PURE__ */ new Date());
    this.monotonicFn = deps.monotonicMs ?? (() => performance.now());
  }
  deps;
  nowFn;
  monotonicFn;
  async runCycle() {
    const endTimer = collectMetricsOutboxRecoveryCycleDuration?.startTimer();
    const report = {
      healthy: false,
      dispatchedPending: 0,
      dispatchedStuck: 0,
      skippedLive: 0,
      skippedPausedChannel: 0,
      reconciledCompleted: 0,
      admittedTotal: 0
    };
    try {
      const now = this.nowFn();
      await this.publishBacklogMetrics(now);
      const brevoPaused = await this.isBrevoPaused(now);
      const snapshot = await this.deps.queueInspector.inspectMailQueue();
      const budget = computeRecoveryBudget(snapshot);
      if (!snapshot.healthy) return report;
      report.healthy = true;
      if (budget.maxTotal > 0) {
        await this.admitCandidates(now, budget, brevoPaused, report);
      }
      collectMetricsOutboxRecoveryLastSuccess?.set(now.getTime() / 1e3);
      return report;
    } finally {
      endTimer?.();
    }
  }
  async admitCandidates(now, initialBudget, brevoPaused, report) {
    const stuckBefore = new Date(now.getTime() - OUTBOX_CONSTANTS.THRESHOLDS.STUCK_SENDING_MS);
    const state = {
      now,
      stuckBefore,
      brevoPaused,
      startMono: this.monotonicFn(),
      budget: initialBudget,
      pendingList: await this.fetchCandidates("pending", now, stuckBefore, initialBudget.priorityOnly),
      stuckList: await this.fetchCandidates("stuck", now, stuckBefore, initialBudget.priorityOnly),
      pendingIdx: 0,
      stuckIdx: 0,
      turn: "pending",
      report
    };
    await this.runAdmissionLoop(state);
    await this.updateCursor("pending", state.pendingList, state.pendingIdx);
    await this.updateCursor("stuck", state.stuckList, state.stuckIdx);
  }
  async runAdmissionLoop(state) {
    while (state.report.admittedTotal < state.budget.maxTotal && this.hasTimeRemaining(state.startMono)) {
      const next = this.pickNextCandidate(state);
      if (!next) return;
      const keepGoing = await this.processCandidate(next.event, next.cls, state);
      if (!keepGoing) return;
      const nextBudget = await this.refreshBudgetIfNeeded(state.report.admittedTotal, state.budget);
      Object.assign(state, { budget: nextBudget });
      if (nextBudget.maxTotal === 0) return;
    }
  }
  async refreshBudgetIfNeeded(admittedTotal, current) {
    if (admittedTotal === 0 || admittedTotal % OUTBOX_CONSTANTS.RECOVERY.PRESSURE_RECHECK_EVERY !== 0) return current;
    const recheck = await this.deps.queueInspector.inspectMailQueue();
    return computeRecoveryBudget(recheck);
  }
  pickNextCandidate(state) {
    const order = state.turn === "pending" ? ["pending", "stuck"] : ["stuck", "pending"];
    for (const cls of order) {
      const picked = this.tryPickClass(cls, state);
      if (picked) {
        state.turn = cls === "pending" ? "stuck" : "pending";
        return { cls, event: picked };
      }
    }
    return null;
  }
  tryPickClass(cls, state) {
    if (cls === "pending") {
      if (state.pendingIdx >= state.pendingList.length || state.report.dispatchedPending >= state.budget.pendingMax) {
        return null;
      }
      const event2 = state.pendingList[state.pendingIdx];
      state.pendingIdx += 1;
      return event2;
    }
    if (state.stuckIdx >= state.stuckList.length || state.report.dispatchedStuck >= state.budget.stuckMax) {
      return null;
    }
    const event = state.stuckList[state.stuckIdx];
    state.stuckIdx += 1;
    return event;
  }
  async processCandidate(event, cls, state) {
    const preflight = await this.preflightCandidate(event, cls, state);
    if (preflight !== "reclaim") return preflight === "continue";
    if (!await this.waitForPacingSlot(state.startMono)) return false;
    const outcome = await this.deps.processor.processEventWithOutcome(
      event,
      cls === "stuck" ? state.stuckBefore : void 0
    );
    collectMetricsOutboxRecoveryEvents?.inc({ class: cls, outcome });
    if (outcome === "dispatched") this.recordDispatched(cls, event, state);
    return true;
  }
  async preflightCandidate(event, cls, state) {
    if (state.brevoPaused && isBrevoOnlyEvent(event)) {
      state.report.skippedPausedChannel += 1;
      collectMetricsOutboxRecoveryEvents?.inc({ class: cls, outcome: "deferred" });
      return "continue";
    }
    const liveAction = await this.checkLiveJobState(event.publicId, cls, state.report);
    if (liveAction !== "absent") return liveAction;
    return cls === "stuck" ? this.checkStuckIdempotency(event, state.report) : "reclaim";
  }
  async checkLiveJobState(publicId, cls, report) {
    const liveState = await this.deps.queueInspector.hasLiveJob(publicId);
    if (liveState === "unknown") return "abort";
    if (liveState === "live") {
      report.skippedLive += 1;
      collectMetricsOutboxRecoveryEvents?.inc({ class: cls, outcome: "live" });
      return "continue";
    }
    return "absent";
  }
  recordDispatched(cls, event, state) {
    state.report.admittedTotal += 1;
    if (cls === "pending") state.report.dispatchedPending += 1;
    else state.report.dispatchedStuck += 1;
    const delaySeconds = Math.max(0, (state.now.getTime() - eligibilityTimeMs(event, cls)) / 1e3);
    collectMetricsOutboxRecoveryDelay?.observe({ class: cls }, delaySeconds);
  }
  async checkStuckIdempotency(event, report) {
    const idem = await this.deps.queueInspector.getIdempotencyStatus(event.publicId);
    if (idem === "unknown") return "abort";
    if (idem === "processing") {
      report.skippedLive += 1;
      collectMetricsOutboxRecoveryEvents?.inc({ class: "stuck", outcome: "live" });
      return "continue";
    }
    if (idem === "completed") {
      await deleteEventSafely(this.deps.outboxRepository, event.publicId, event.dispatchVersion);
      report.reconciledCompleted += 1;
      collectMetricsOutboxRecoveryEvents?.inc({ class: "stuck", outcome: "reconciled" });
      return "continue";
    }
    return "reclaim";
  }
  async waitForPacingSlot(startMono) {
    const spacing = OUTBOX_CONSTANTS.RECOVERY.ADMISSION_SPACING_MS;
    while (this.hasTimeRemaining(startMono)) {
      const slot = await this.deps.pacing.tryAcquireSlot(spacing);
      if (slot === "acquired") return true;
      if (slot === "error") return false;
      await this.deps.pacing.sleep(Math.min(spacing, 500));
    }
    return false;
  }
  hasTimeRemaining(startMono) {
    return this.monotonicFn() - startMono < OUTBOX_CONSTANTS.RECOVERY.CYCLE_BUDGET_MS;
  }
  async fetchCandidates(cls, now, stuckBefore, onlyExpiring) {
    const afterId = await this.deps.cursorStore.get(cls);
    const limit = OUTBOX_CONSTANTS.RECOVERY.INSPECT_LIMIT_PER_CLASS;
    const res = cls === "pending" ? await this.fetchPendingPage(now, limit, afterId, onlyExpiring) : await this.fetchStuckPage(stuckBefore, limit, afterId, onlyExpiring);
    if (isErr(res)) {
      logger.error({ cls, error: res.error }, "Falha ao consultar candidatos de recupera\xE7\xE3o da outbox");
      return [];
    }
    return res.value;
  }
  fetchPendingPage(now, limit, afterId, onlyExpiring) {
    if (!this.deps.outboxRepository.findPendingDue) return this.deps.outboxRepository.findPending(limit);
    return this.deps.outboxRepository.findPendingDue({
      now,
      occurredBefore: new Date(now.getTime() - OUTBOX_CONSTANTS.THRESHOLDS.PENDING_MIN_AGE_MS),
      limit,
      afterId,
      onlyExpiring
    });
  }
  fetchStuckPage(stuckBefore, limit, afterId, onlyExpiring) {
    if (!this.deps.outboxRepository.findStuckCursor) return this.deps.outboxRepository.findStuck(stuckBefore, limit);
    return this.deps.outboxRepository.findStuckCursor({ stuckBefore, limit, afterId, onlyExpiring });
  }
  async updateCursor(cls, list, processedCount) {
    const limit = OUTBOX_CONSTANTS.RECOVERY.INSPECT_LIMIT_PER_CLASS;
    if (list.length < limit && processedCount >= list.length) {
      await this.deps.cursorStore.set(cls, void 0);
      return;
    }
    const lastProcessed = processedCount > 0 ? list[processedCount - 1] : void 0;
    if (lastProcessed) {
      await this.deps.cursorStore.set(cls, lastProcessed.id);
    }
  }
  async isBrevoPaused(now) {
    if (!this.deps.channelControl) return false;
    const res = await this.deps.channelControl.getChannelState("brevo", now);
    const paused = !isErr(res) && res.value.paused;
    collectMetricsMailChannelPaused?.set({ channel: "brevo" }, paused ? 1 : 0);
    return paused;
  }
  async publishBacklogMetrics(now) {
    if (!this.deps.outboxRepository.getBacklogMetrics) return;
    const res = await this.deps.outboxRepository.getBacklogMetrics(now, OUTBOX_CONSTANTS.THRESHOLDS.STUCK_SENDING_MS);
    if (isErr(res)) return;
    collectMetricsOutboxOldestPendingAge?.set(ageSeconds(now, res.value.oldestPendingOccurredAt));
    collectMetricsOutboxOldestDueAge?.set(ageSeconds(now, res.value.oldestDueAt));
    collectMetricsOutboxStuckSendingGauge?.set(res.value.stuckSendingCount);
  }
};

// src/infra/outbox/workers/outbox-recovery-worker.ts
var LIVE_JOB_STATES = /* @__PURE__ */ new Set(["waiting", "active", "delayed", "prioritized", "waiting-children"]);
var CURSOR_TTL_SECONDS = 300;
async function inspectMailQueueSnapshot() {
  try {
    const mailQueue = getMailQueue();
    const [counts, isPaused, readyJobs] = await Promise.all([
      mailQueue.getJobCounts("waiting", "prioritized"),
      mailQueue.isPaused(),
      mailQueue.getJobs(["waiting", "prioritized"], 0, 0, true)
    ]);
    const waitingCount = counts.waiting + counts.prioritized;
    const oldestTs = readyJobs[0]?.timestamp;
    const oldestReadyAgeMs = oldestTs ? Math.max(0, Date.now() - oldestTs) : 0;
    return { waitingCount, oldestReadyAgeMs, isPaused, healthy: true };
  } catch (err2) {
    logger.warn({ err: err2 }, "Leitura inconclusiva da Mail Queue durante recupera\xE7\xE3o da outbox");
    return { waitingCount: 0, oldestReadyAgeMs: 0, isPaused: false, healthy: false };
  }
}
async function inspectLiveJob(publicId) {
  try {
    const [mailJob, dispatchJob] = await Promise.all([
      getMailQueue().getJob(publicId),
      getOutboxDispatchQueue().getJob(publicId)
    ]);
    for (const job of [mailJob, dispatchJob]) {
      if (job && LIVE_JOB_STATES.has(await job.getState())) return "live";
    }
    return "absent";
  } catch {
    return "unknown";
  }
}
async function inspectIdempotency(redis, publicId) {
  try {
    const val = await redis.get(`${REDIS_CONSTANTS.KEYS.IDEMPOTENCY_EMAIL_PREFIX}${publicId}`);
    if (val === "completed" || val === "processing") return val;
    return "none";
  } catch {
    return "unknown";
  }
}
function makeLiveQueueInspector() {
  const redis = getRedisCache();
  return {
    inspectMailQueue: inspectMailQueueSnapshot,
    hasLiveJob: inspectLiveJob,
    getIdempotencyStatus: (publicId) => inspectIdempotency(redis, publicId)
  };
}
function makeRedisPacing() {
  const redis = getRedisCache();
  return {
    async tryAcquireSlot(ttlMs) {
      try {
        const res = await redis.set(OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_RECOVERY_ADMISSION, "1", "PX", ttlMs, "NX");
        return res === "OK" ? "acquired" : "busy";
      } catch {
        return "error";
      }
    },
    sleep(ms5) {
      return new Promise((resolve) => setTimeout(resolve, ms5));
    }
  };
}
function makeRedisCursorStore() {
  const redis = getRedisCache();
  const keyFor = (cls) => cls === "pending" ? OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_RECOVERY_PENDING_CURSOR : OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_RECOVERY_STUCK_CURSOR;
  return {
    async get(cls) {
      try {
        const val = await redis.get(keyFor(cls));
        const parsed = val ? Number(val) : Number.NaN;
        return Number.isInteger(parsed) && parsed > 0 ? parsed : void 0;
      } catch {
        return void 0;
      }
    },
    async set(cls, lastId) {
      try {
        if (lastId === void 0) await redis.del(keyFor(cls));
        else await redis.set(keyFor(cls), String(lastId), "EX", CURSOR_TTL_SECONDS);
      } catch {
      }
    }
  };
}
function startOutboxRecoveryWorker(outboxRepository, processor) {
  const workerConnection = createWorkerConnection();
  attachRedisLogger(workerConnection, "OutboxRecoveryWorker");
  const service = new OutboxRecoveryService({
    outboxRepository,
    processor,
    channelControl: new PrismaMailChannelControlRepository(),
    queueInspector: makeLiveQueueInspector(),
    pacing: makeRedisPacing(),
    cursorStore: makeRedisCursorStore()
  });
  const worker2 = new import_bullmq6.Worker(
    QUEUE.NAMES.OUTBOX_RECOVERY,
    async () => {
      await service.runCycle();
    },
    {
      connection: workerConnection,
      concurrency: WORKER_CONSTANTS.OUTBOX_RECOVERY.CONCURRENCY_LIMIT,
      lockDuration: WORKER_CONSTANTS.OUTBOX_RECOVERY.LOCK_DURATION_MS,
      stalledInterval: WORKER_CONSTANTS.OUTBOX_RECOVERY.STALLED_INTERVAL_MS
    }
  );
  logWorkerErrors(worker2, "OutboxRecoveryWorker");
  logger.info("Worker dedicado de recupera\xE7\xE3o da Outbox iniciado.");
  return worker2;
}

// src/common/messages/constants/logs/distributed-lock.ts
var LOCK_LOGS = {
  ACQUIRE_FAILED: "Falha ao tentar adquirir Distributed Lock",
  RENEW_FAILED: "Falha ao tentar renovar Distributed Lock",
  RENEW_EXPIRED: "Distributed Lock n\xE3o renovado: expirou ou pertence a outra inst\xE2ncia",
  RELEASE_EXPIRED: "Distributed Lock j\xE1 havia expirado ou pertencia a outra inst\xE2ncia no momento do release",
  RELEASE_FAILED: "Falha ao liberar Distributed Lock (ele expirar\xE1 sozinho pelo TTL)"
};

// src/infra/distributed-lock/distributed-lock.ts
var import_node_crypto = require("crypto");

// src/infra/metrics/lock-metrics.ts
var import_prom_client3 = require("prom-client");
var registry3 = getRegistry();
var collectMetricsLockAcquired = registry3 ? new import_prom_client3.Counter({
  name: "distributed_lock_acquired_total",
  help: "Successful lock acquisitions",
  labelNames: ["key"],
  registers: [registry3]
}) : null;
var collectMetricsLockContention = registry3 ? new import_prom_client3.Counter({
  name: "distributed_lock_contention_total",
  help: "Failed acquisitions (lock held by another)",
  labelNames: ["key"],
  registers: [registry3]
}) : null;
var collectMetricsLockReleased = registry3 ? new import_prom_client3.Counter({
  name: "distributed_lock_released_total",
  help: "Successful releases",
  labelNames: ["key"],
  registers: [registry3]
}) : null;
var collectMetricsLockExpired = registry3 ? new import_prom_client3.Counter({
  name: "distributed_lock_expired_total",
  help: "Release/renew found lock expired or owned by another instance",
  labelNames: ["key"],
  registers: [registry3]
}) : null;
var collectMetricsLockErrors = registry3 ? new import_prom_client3.Counter({
  name: "distributed_lock_errors_total",
  help: "Redis/infrastructure failures during lock operations",
  labelNames: ["operation"],
  registers: [registry3]
}) : null;
var collectMetricsLockDuration = registry3 ? new import_prom_client3.Histogram({
  name: "distributed_lock_duration_seconds",
  help: "Time between acquire and release",
  labelNames: ["key"],
  buckets: [0.1, 0.5, 1, 5, 10, 30, 60],
  registers: [registry3]
}) : null;

// src/infra/distributed-lock/distributed-lock.ts
var lockHoldStart = /* @__PURE__ */ new Map();
var RELEASE_SCRIPT = `
  if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("del", KEYS[1])
  else
    return 0
  end
`;
var RENEW_SCRIPT = `
  if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("pexpire", KEYS[1], ARGV[2])
  else
    return 0
  end
`;
function getLockRedis() {
  const redisCache = getRedisCache();
  if (typeof redisCache.releaseLock !== "function") {
    redisCache.defineCommand("releaseLock", {
      numberOfKeys: 1,
      lua: RELEASE_SCRIPT
    });
    redisCache.defineCommand("renewLock", {
      numberOfKeys: 1,
      lua: RENEW_SCRIPT
    });
  }
  return redisCache;
}
var DistributedLock = class {
  /**
   * Tenta adquirir um lock exclusivo via SET NX PX (atômico).
   *
   * Gera um token UUID v4 único por aquisição e o armazena como valor da
   * chave Redis. Esse token é o "título de propriedade" do lock: apenas
   * quem o possui pode renová-lo ou liberá-lo.
   *
   * @param key    - Identificador único do recurso (ex: 'lock:outbox-processor')
   * @param ttlMs  - Tempo de vida inicial do lock em ms.
   *                 Serve como teto de segurança contra deadlock eterno em caso de crash.
   * @returns O token do lock se adquirido, null se já estava ocupado por outra instância.
   */
  static async acquire(key, ttlMs) {
    const token = (0, import_node_crypto.randomUUID)();
    const redisCache = getRedisCache();
    try {
      const result = await redisCache.set(key, token, "PX", ttlMs, "NX");
      if (result !== "OK") {
        collectMetricsLockContention?.inc({ key });
        return null;
      }
      recordAcquisition(key, token);
      return token;
    } catch (error) {
      collectMetricsLockErrors?.inc({ operation: "acquire" });
      logger.error({ error, key }, LOCK_LOGS.ACQUIRE_FAILED);
      return null;
    }
  }
  /**
   * Renova o TTL de um lock já adquirido (sliding TTL).
   *
   * Usa um script Lua para verificar atomicamente se o token ainda
   * pertence a esta instância antes de estender o TTL. Se o lock tiver
   * expirado e sido adquirido por outra instância, retorna false sem
   * alterar o estado do Redis.
   *
   * @param key    - A mesma chave usada no acquire
   * @param token  - O token retornado pelo acquire
   * @param ttlMs  - Novo TTL a partir de agora, em ms
   * @returns true se o lock ainda pertence a esta instância e foi renovado,
   *          false se o lock expirou ou foi assumido por outra instância.
   */
  static async renew(key, token, ttlMs) {
    const redisCache = getLockRedis();
    try {
      const result = await redisCache.renewLock(key, token, String(ttlMs));
      const renewed = result === 1;
      if (!renewed) {
        collectMetricsLockExpired?.inc({ key });
        logger.warn({ key }, LOCK_LOGS.RENEW_EXPIRED);
      }
      return renewed;
    } catch (error) {
      collectMetricsLockErrors?.inc({ operation: "renew" });
      logger.error({ error, key }, LOCK_LOGS.RENEW_FAILED);
      return false;
    }
  }
  /**
   * Libera o lock manualmente ao fim do trabalho.
   *
   * Usa um script Lua para garantir atomicidade entre a verificação do
   * owner e a deleção da chave. Se o lock já expirou e foi adquirido por
   * outra instância, o DEL não ocorre — protegendo o lock alheio.
   *
   * @param key   - A mesma chave usada no acquire
   * @param token - O token retornado pelo acquire
   */
  static async release(key, token) {
    const redisCache = getLockRedis();
    try {
      const result = await redisCache.releaseLock(key, token);
      recordReleaseOutcome(key, result === 0);
    } catch (error) {
      collectMetricsLockErrors?.inc({ operation: "release" });
      logger.warn({ error, key }, LOCK_LOGS.RELEASE_FAILED);
    } finally {
      observeHoldDuration(key, token);
    }
  }
};
function recordAcquisition(key, token) {
  collectMetricsLockAcquired?.inc({ key });
  if (collectMetricsLockDuration) {
    lockHoldStart.set(token, Date.now());
  }
}
function recordReleaseOutcome(key, alreadyExpired) {
  if (alreadyExpired) {
    collectMetricsLockExpired?.inc({ key });
    logger.warn({ key }, LOCK_LOGS.RELEASE_EXPIRED);
    return;
  }
  collectMetricsLockReleased?.inc({ key });
}
function observeHoldDuration(key, token) {
  if (!collectMetricsLockDuration) {
    return;
  }
  const start = lockHoldStart.get(token);
  if (start !== void 0) {
    collectMetricsLockDuration.observe({ key }, (Date.now() - start) / 1e3);
  }
  lockHoldStart.delete(token);
}

// src/infra/distributed-lock/with-distributed-lock.ts
var LockLostError = class extends Error {
  constructor(lockKey) {
    super(`Distributed lock lost during execution: ${lockKey}`);
    this.lockKey = lockKey;
    this.name = "LockLostError";
  }
  lockKey;
};
async function withDistributedLock(params) {
  const { lockKey, ttlMs, skippedMessage, work } = params;
  const token = await DistributedLock.acquire(lockKey, ttlMs);
  if (!token) {
    if (skippedMessage) logger.warn(skippedMessage);
    return false;
  }
  try {
    await work(async () => {
      const renewed = await DistributedLock.renew(lockKey, token, ttlMs);
      if (!renewed) {
        throw new LockLostError(lockKey);
      }
    });
    return true;
  } finally {
    await DistributedLock.release(lockKey, token);
  }
}

// src/infra/outbox/jobs/outbox-processor.ts
var OutboxProcessor = class {
  constructor(outboxRepository, dispatchRegistry) {
    this.outboxRepository = outboxRepository;
    this.dispatchRegistry = dispatchRegistry;
  }
  outboxRepository;
  dispatchRegistry;
  LOCK_KEY = OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_PROCESSOR;
  LOCK_TTL_MS = OUTBOX_CONSTANTS.LOCK_TTL_MS.DEFAULT;
  async processByPublicId(publicId) {
    const found = await this.outboxRepository.findByPublicId(publicId);
    if (isErr(found)) throw found.error;
    const event = found.value;
    if (event?.status !== "PENDING" /* PENDING */) return "not_found";
    return this.processEventWithOutcome(event);
  }
  async processPendingEvents() {
    await withDistributedLock({
      lockKey: this.LOCK_KEY,
      ttlMs: this.LOCK_TTL_MS,
      skippedMessage: OUTBOX_LOGS.SKIPPED_ANOTHER_RUNNING,
      work: async (renew) => {
        const pendingEventsResult = await this.outboxRepository.findPending(OUTBOX_CONSTANTS.THRESHOLDS.PENDING_FETCH_LIMIT);
        if (isErr(pendingEventsResult)) throw pendingEventsResult.error;
        const pendingEvents = pendingEventsResult.value;
        if (pendingEvents.length === 0) return;
        logger.info(`Processando ${pendingEvents.length} eventos pendentes da Outbox...`);
        for (const event of pendingEvents) {
          await renew();
          await this.processSingleEvent(event);
        }
      }
    });
  }
  async processStuckSendingEvents() {
    await withDistributedLock({
      lockKey: OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_RECOVERY,
      ttlMs: this.LOCK_TTL_MS,
      work: async (renew) => {
        const thresholdDate = new Date(Date.now() - OUTBOX_CONSTANTS.THRESHOLDS.STUCK_SENDING_MS);
        const stuckEventsResult = await this.outboxRepository.findStuck(
          thresholdDate,
          OUTBOX_CONSTANTS.THRESHOLDS.STUCK_FETCH_LIMIT
        );
        if (isErr(stuckEventsResult)) throw stuckEventsResult.error;
        const stuckEvents = stuckEventsResult.value;
        if (stuckEvents.length === 0) return;
        logger.warn(`Encontrados ${stuckEvents.length} eventos travados em SENDING. Iniciando recupera\xE7\xE3o...`);
        for (const event of stuckEvents) {
          await renew();
          await this.processSingleEvent(event, thresholdDate);
        }
      }
    });
  }
  async processSingleEvent(event, stuckBefore) {
    await this.processEventWithOutcome(event, stuckBefore);
  }
  async processEventWithOutcome(event, stuckBefore) {
    const blocked = await this.evaluatePreconditions(event);
    if (blocked) return blocked;
    const observedVersion = event.dispatchVersion ?? 0;
    const observedAttempts = event.attempts;
    const claimed = await this.tryClaimEvent(event, stuckBefore);
    if (!claimed) return "contention";
    if (stuckBefore) collectMetricsOutboxEventsStuckSendingEventsRecovered?.inc();
    return this.dispatchOrRevert(event, observedVersion + 1, observedAttempts + 1);
  }
  async evaluatePreconditions(event) {
    if (isExpired(event)) {
      await this.discardExpired(event);
      return "expired";
    }
    if (event.attempts >= OUTBOX_CONSTANTS.THRESHOLDS.MAX_DISPATCH_ATTEMPTS) {
      await this.markPoisoned(event);
      return "terminal";
    }
    return isFutureBackoff(event) ? "deferred" : null;
  }
  async tryClaimEvent(event, stuckBefore) {
    const claimResult = await this.outboxRepository.claim({
      publicId: event.publicId,
      fromStatus: event.status,
      ...event.dispatchVersion !== void 0 ? { expectedVersion: event.dispatchVersion } : {},
      stuckBefore,
      maxAttempts: OUTBOX_CONSTANTS.THRESHOLDS.MAX_DISPATCH_ATTEMPTS
    });
    if (isErr(claimResult)) {
      logger.error({ publicId: event.publicId, error: claimResult.error }, OUTBOX_LOGS.STATUS_UPDATE_FAILED);
      return false;
    }
    if (!claimResult.value) {
      collectMetricsOutboxEventsClaimed?.inc({ outcome: "contention" });
      logger.info({ publicId: event.publicId }, "Evento n\xE3o reivindicado (j\xE1 em processamento ou em disputa). Pulando.");
      return false;
    }
    collectMetricsOutboxEventsClaimed?.inc({ outcome: "claimed" });
    return true;
  }
  async discardExpired(event) {
    const deleteResult = await this.outboxRepository.delete(event.publicId);
    if (isErr(deleteResult)) {
      logger.error({ publicId: event.publicId, error: deleteResult.error }, OUTBOX_LOGS.EXPIRED_EVENT_DELETE_ERROR);
      captureError(deleteResult.error, { publicId: event.publicId });
      return;
    }
    collectMetricsOutboxEventsExpired?.inc();
    logger.info({ publicId: event.publicId, type: event.type }, OUTBOX_LOGS.EXPIRED_EVENT_DELETED);
  }
  async markPoisoned(event) {
    const failResult = await markTerminalFailedSafely(
      this.outboxRepository,
      {
        publicId: event.publicId,
        dispatchVersion: event.dispatchVersion,
        lastErrorCode: OUTBOX_ERROR_CODES.TRANSIENT_EXHAUSTED
      },
      "FAILED" /* FAILED */
    );
    if (isErr(failResult)) {
      logger.error({ publicId: event.publicId, error: failResult.error }, OUTBOX_LOGS.FAILED_MARK_ERROR);
      captureError(failResult.error, { publicId: event.publicId });
      return;
    }
    collectMetricsOutboxEventsMarkedAsTerminalFail?.inc();
    logger.warn({ publicId: event.publicId, attempts: event.attempts }, OUTBOX_LOGS.MARKED_FAILED);
    captureError(new Error(OUTBOX_LOGS.MARKED_FAILED), { publicId: event.publicId, attempts: event.attempts });
  }
  async dispatchOrRevert(event, claimedVersion, claimedAttempt) {
    try {
      await this.dispatchToBullMQ(event, claimedVersion, claimedAttempt);
      collectMetricsOutboxEventsDispatched?.inc();
      return "dispatched";
    } catch (error) {
      await this.revertAfterDispatchError(event, claimedVersion, claimedAttempt, error);
      return "reverted";
    }
  }
  async revertAfterDispatchError(event, claimedVersion, claimedAttempt, error) {
    const revertResult = await this.persistDispatchRevert(event.publicId, claimedVersion, claimedAttempt);
    if (isErr(revertResult)) {
      collectMetricsOutboxEventsRevertFailed?.inc();
      logger.error({ publicId: event.publicId, error: revertResult.error }, OUTBOX_LOGS.REVERT_FATAL);
      captureError(revertResult.error, { publicId: event.publicId });
      return;
    }
    collectMetricsOutboxEventsReverted?.inc();
    logger.error({ publicId: event.publicId, error }, OUTBOX_LOGS.DISPATCH_REVERTED);
  }
  persistDispatchRevert(publicId, claimedVersion, claimedAttempt) {
    const nextAttemptAt = computeOutboxNextAttemptAt(claimedAttempt);
    if (nextAttemptAt === null) {
      return markTerminalFailedSafely(
        this.outboxRepository,
        {
          publicId,
          dispatchVersion: claimedVersion,
          fromStatus: "SENDING" /* SENDING */,
          lastErrorCode: OUTBOX_ERROR_CODES.ENQUEUE_FAILED
        },
        "FAILED" /* FAILED */
      );
    }
    return revertToPendingSafely(
      this.outboxRepository,
      { publicId, dispatchVersion: claimedVersion, nextAttemptAt, lastErrorCode: OUTBOX_ERROR_CODES.ENQUEUE_FAILED },
      "PENDING" /* PENDING */
    );
  }
  async dispatchToBullMQ(event, claimedVersion, claimedAttempt) {
    const strategyResult = this.dispatchRegistry.resolve(event.type);
    if (isErr(strategyResult)) throw strategyResult.error;
    const planResult = await strategyResult.value.buildDispatch(event);
    if (isErr(planResult)) throw planResult.error;
    const { emails, jobOptions } = planResult.value;
    const finalEmails = selectEmailsToDispatch(event, emails);
    await getMailQueue().add(
      QUEUE.JOBS.OUTBOX_DISPATCH,
      {
        publicId: event.publicId,
        emails: finalEmails,
        dispatchVersion: claimedVersion,
        attemptNumber: claimedAttempt,
        ...event.expiresAt ? { expiresAt: new Date(event.expiresAt).toISOString() } : {}
      },
      { jobId: event.publicId, ...jobOptions }
    );
  }
};
function selectEmailsToDispatch(event, emails) {
  const permanentKeys = new Set(event.permanentRecipientKeys ?? []);
  const nonPermanent = emails.filter((e) => !permanentKeys.has(resolveRecipientKey(e)) && !permanentKeys.has(e.to));
  if (event.pendingRecipients.length === 0) return nonPermanent;
  const pendingSet = new Set(event.pendingRecipients);
  const filtered = nonPermanent.filter((e) => pendingSet.has(resolveRecipientKey(e)) || pendingSet.has(e.to));
  if (filtered.length > 0) return filtered;
  logger.warn({ publicId: event.publicId }, OUTBOX_LOGS.PENDING_RECIPIENTS_UNRESOLVED);
  return nonPermanent;
}
function isExpired(event) {
  return Boolean(event.expiresAt) && new Date(event.expiresAt).getTime() <= Date.now();
}
function isFutureBackoff(event) {
  return event.status === "PENDING" /* PENDING */ && Boolean(event.nextAttemptAt) && new Date(event.nextAttemptAt).getTime() > Date.now();
}

// src/infra/metrics/analytics-metrics.ts
var import_prom_client4 = require("prom-client");
var registry4 = getRegistry();
var collectMetricsAnalyticsRetentionDeleted = registry4 ? new import_prom_client4.Counter({
  name: "analytics_retention_deleted_total",
  help: "Analytics rows deleted by the retention sweep",
  labelNames: ["table"],
  registers: [registry4]
}) : null;
var collectMetricsAnalyticsRetentionRuns = registry4 ? new import_prom_client4.Counter({
  name: "analytics_retention_runs_total",
  help: "Analytics retention sweep executions",
  registers: [registry4]
}) : null;
var collectMetricsAnalyticsCookieSupersededSecret = registry4 ? new import_prom_client4.Counter({
  name: "analytics_cookie_superseded_secret_total",
  help: "Signed analytics cookies presented that verified against a rotated-out secret",
  labelNames: ["cookie"],
  registers: [registry4]
}) : null;

// src/infra/outbox/jobs/analytics-retention.ts
var import_ms2 = __toESM(require("ms"));
var AnalyticsRetention = class {
  constructor(analyticsRepository) {
    this.analyticsRepository = analyticsRepository;
  }
  analyticsRepository;
  LOCK_TTL_MS = ANALYTICS_CONSTANTS.LOCK_TTL_MS.DEFAULT;
  async purgeExpiredData() {
    await withDistributedLock({
      lockKey: ANALYTICS_CONSTANTS.LOCK_KEYS.ANALYTICS_RETENTION,
      ttlMs: this.LOCK_TTL_MS,
      work: async (renew) => {
        collectMetricsAnalyticsRetentionRuns?.inc();
        const deleted = {};
        const failures = [];
        for (const target of this.targets()) {
          const purged = await this.purgeInBatches(target, renew);
          deleted[target.table] = purged.deleted;
          if (purged.error) failures.push(purged.error);
        }
        logger.info({ deleted }, ANALYTICS_LOGS.RETENTION_DONE);
        if (failures.length > 0) throw failures[0];
      }
    });
  }
  targets() {
    return [
      {
        table: "analytics_events",
        days: env.ANALYTICS_RETENTION_EVENTS_DAYS,
        purge: (cutoff, size) => this.analyticsRepository.purgeEventsOlderThan(cutoff, size)
      },
      {
        table: "analytics_sessions",
        days: env.ANALYTICS_RETENTION_SESSIONS_DAYS,
        purge: (cutoff, size) => this.analyticsRepository.purgeSessionsOlderThan(cutoff, size)
      },
      {
        table: "analytics_visitors",
        days: env.ANALYTICS_RETENTION_VISITORS_DAYS,
        purge: (cutoff, size) => this.analyticsRepository.purgeVisitorsInactiveSince(cutoff, size)
      }
    ];
  }
  /**
   * Loops one bounded batch at a time, renewing the lock between them, until a
   * pass deletes nothing or the per-run ceiling is reached.
   *
   * A repository failure ENDS this target and is handed back rather than thrown:
   * retention is not transactional, and aborting the whole sweep because one
   * table erred would let the other two grow unbounded.
   */
  isBudgetExhausted(batch, startedAt) {
    return batch > 0 && performance.now() - startedAt >= OUTBOX_CONSTANTS.RETENTION.BUDGET_MS;
  }
  async purgeInBatches(target, renew) {
    const cutoff = new Date(Date.now() - (0, import_ms2.default)(`${target.days}d`));
    const startedAt = performance.now();
    let deleted = 0;
    for (let batch = 0; batch < ANALYTICS_CONSTANTS.RETENTION.MAX_BATCHES_PER_RUN; batch++) {
      if (this.isBudgetExhausted(batch, startedAt)) break;
      const result = await target.purge(cutoff, ANALYTICS_CONSTANTS.RETENTION.BATCH_SIZE);
      if (isErr(result)) {
        logger.error({ error: result.error, table: target.table }, ANALYTICS_LOGS.RETENTION_ERROR);
        return { deleted, error: result.error };
      }
      if (result.value === 0) break;
      deleted += result.value;
      collectMetricsAnalyticsRetentionDeleted?.inc({ table: target.table }, result.value);
      await renew();
    }
    return { deleted };
  }
};

// src/infra/outbox/jobs/outbox-maintenance.ts
var import_ms3 = __toESM(require("ms"));
function jitteredDelayMs(baseMs, jitter, randomFn) {
  const u = Math.min(1, Math.max(0, randomFn()));
  return Math.round(baseMs * (1 - jitter * u));
}
function formatRoundId(date) {
  return date.toISOString().replaceAll(/\D/g, "").slice(0, 14);
}
function resolveDeleteRuntime(options) {
  return {
    monotonic: options.monotonicMs ?? (() => performance.now()),
    randomFn: options.randomFn ?? Math.random,
    sleepFn: options.sleepFn ?? ((delay) => new Promise((r) => setTimeout(r, delay))),
    budgetMs: options.budgetMs ?? OUTBOX_CONSTANTS.RETENTION.BUDGET_MS,
    pauseMs: options.pauseMs ?? OUTBOX_CONSTANTS.RETENTION.PAUSE_MS,
    batchSize: OUTBOX_CONSTANTS.RETENTION.BATCH_SIZE
  };
}
var OutboxMaintenance = class {
  constructor(outboxRepository) {
    this.outboxRepository = outboxRepository;
  }
  outboxRepository;
  LOCK_TTL_MS = OUTBOX_CONSTANTS.LOCK_TTL_MS.DEFAULT;
  async sweepExpiredEvents(options = {}) {
    const cutoff = options.cutoff ?? /* @__PURE__ */ new Date();
    const result = await this.runIncrementalDelete({
      operation: "expiry_sweep",
      lockKey: OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_EXPIRY_SWEEP,
      continuationJobName: QUEUE.JOBS.EXPIRY_SWEEP_CONTINUATION,
      continuationPrefix: "cleanup-expiry",
      cutoff,
      options,
      deleteBatch: (size) => this.outboxRepository.deleteExpired(cutoff, size)
    });
    if (result.deleted > 0)
      logger.info({ deleted: result.deleted, completed: result.completed }, OUTBOX_LOGS.EXPIRY_SWEEP_DELETED);
    return result;
  }
  /**
   * 06:00 UTC (03:00 BRT): audita eventos válidos (PENDING/SENDING) com mais de
   * 14 dias sem excluí-los por idade, impedindo perda silenciosa de dados.
   */
  async purgeOldEvents() {
    let pending = 0;
    let sending = 0;
    const acquired = await withDistributedLock({
      lockKey: OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_RETENTION,
      ttlMs: this.LOCK_TTL_MS,
      work: async () => {
        const cutoff = new Date(Date.now() - (0, import_ms3.default)(`${OUTBOX_CONSTANTS.RETENTION.DAYS}d`));
        if (!this.outboxRepository.countValidOlderThan) return;
        const res = await this.outboxRepository.countValidOlderThan(cutoff);
        if (isErr(res)) throw res.error;
        pending = res.value.pending;
        sending = res.value.sending;
      }
    });
    if (pending + sending > 0) {
      logger.warn(
        { pending, sending, days: OUTBOX_CONSTANTS.RETENTION.DAYS },
        OUTBOX_LOGS.RETENTION_PURGED_NON_TERMINAL
      );
    }
    return { acquired, completed: acquired, deleted: 0, batches: 0, continued: false };
  }
  async purgeFailedEvents(customCutoff, options = {}) {
    const cutoff = customCutoff ?? options.cutoff ?? new Date(Date.now() - (0, import_ms3.default)(`${OUTBOX_CONSTANTS.RETENTION.FAILED_DAYS}d`));
    const result = await this.runIncrementalDelete({
      operation: "failed_purge",
      lockKey: OUTBOX_CONSTANTS.LOCK_KEYS.OUTBOX_FAILED_PURGE,
      continuationJobName: QUEUE.JOBS.FAILED_JOBS_CONTINUATION,
      continuationPrefix: "cleanup-failed",
      cutoff,
      options,
      deleteBatch: (size) => this.outboxRepository.deleteFailedOlderThan(cutoff, size)
    });
    if (result.deleted > 0)
      logger.info({ deleted: result.deleted, completed: result.completed }, OUTBOX_LOGS.FAILED_PURGED);
    return result;
  }
  async runIncrementalDelete(params) {
    const state = { deleted: 0, batches: 0, hasMore: false };
    const runtime = resolveDeleteRuntime(params.options);
    const acquired = await withDistributedLock({
      lockKey: params.lockKey,
      ttlMs: this.LOCK_TTL_MS,
      work: async (renew) => {
        const hasMore = await this.executeDeleteLoop(params, runtime, state, renew);
        Object.assign(state, { hasMore });
      }
    });
    if (!acquired) return { acquired: false, completed: false, deleted: 0, batches: 0, continued: false };
    if (state.hasMore) await this.enqueueContinuation(params, runtime.randomFn);
    return {
      acquired: true,
      completed: !state.hasMore,
      deleted: state.deleted,
      batches: state.batches,
      continued: state.hasMore
    };
  }
  async executeDeleteLoop(params, runtime, state, renew) {
    const startedAt = runtime.monotonic();
    let lastDeleted = runtime.batchSize;
    while (lastDeleted === runtime.batchSize) {
      if (state.batches > 0 && runtime.monotonic() - startedAt >= runtime.budgetMs) return true;
      lastDeleted = await this.deleteOneBatch(params, runtime.batchSize, state, renew);
      if (lastDeleted === runtime.batchSize && await this.shouldStopAfterPause(startedAt, runtime)) return true;
    }
    return false;
  }
  async deleteOneBatch(params, batchSize, state, renew) {
    await renew();
    const res = await params.deleteBatch(batchSize);
    if (isErr(res)) throw res.error;
    state.batches += 1;
    state.deleted += res.value;
    collectMetricsOutboxCleanupBatches?.inc({ operation: params.operation });
    if (res.value > 0) collectMetricsOutboxMaintenanceDeleted?.inc({ operation: params.operation }, res.value);
    return res.value;
  }
  async shouldStopAfterPause(startedAt, runtime) {
    if (runtime.pauseMs <= 0) return false;
    const pause = jitteredDelayMs(runtime.pauseMs, OUTBOX_CONSTANTS.RETENTION.PAUSE_JITTER, runtime.randomFn);
    if (runtime.monotonic() - startedAt + pause >= runtime.budgetMs) return true;
    await runtime.sleepFn(pause);
    return false;
  }
  async enqueueContinuation(params, randomFn) {
    const roundId = params.options.roundId ?? formatRoundId(params.cutoff);
    const nextSeq = (params.options.sequence ?? 0) + 1;
    const jobId = `${params.continuationPrefix}-${roundId}-${nextSeq}`;
    const delayMs = jitteredDelayMs(
      OUTBOX_CONSTANTS.RETENTION.CONTINUATION_DELAY_MS,
      OUTBOX_CONSTANTS.RETENTION.PAUSE_JITTER,
      randomFn
    );
    const schedule = params.options.scheduleContinuation ?? enqueueMaintenanceContinuation;
    await schedule(
      params.continuationJobName,
      jobId,
      { cutoffIso: params.cutoff.toISOString(), roundId, sequence: nextSeq },
      delayMs
    );
    collectMetricsOutboxCleanupContinuations?.inc({ operation: params.operation });
  }
};

// src/modules/analytics/presenters/projections/analytics-session-attributes.ts
var OPTIONAL_SESSION_FIELDS = [
  "userId",
  "ipAddress",
  "browser",
  "os",
  "device",
  "language",
  "referrer",
  "landingPath",
  "utmSource",
  "utmMedium",
  "utmCampaign",
  "utmTerm",
  "utmContent"
];
function toSessionAttributes(data) {
  const optional = Object.fromEntries(OPTIONAL_SESSION_FIELDS.map((field) => [field, data[field] ?? null]));
  return { visitorId: data.visitorId, ...optional };
}
var FIRST_TOUCH_FIELDS = ["firstUtmSource", "firstUtmMedium", "firstUtmCampaign", "firstLandingPath"];
function toVisitorCreateAttributes(data) {
  const firstTouch = Object.fromEntries(FIRST_TOUCH_FIELDS.map((field) => [field, data[field] ?? null]));
  return { visitorId: data.visitorId, userId: data.userId ?? null, ...firstTouch };
}
function toEventAttributes(data) {
  return {
    title: data.title ?? null,
    referrer: data.referrer ?? null,
    durationMs: data.durationMs ?? null,
    scrollDepth: data.scrollDepth ?? null
  };
}

// src/modules/analytics/repositories/prisma-analytics.repository.ts
var PrismaAnalyticsRepository = class {
  async upsertVisitor(data) {
    try {
      const visitor = await prisma.analyticsVisitor.upsert({
        where: { visitorId: data.visitorId },
        // First-touch attribution is absent from `update` on purpose: it records
        // the campaign that acquired the visitor and must survive later ones.
        // `lastSeenAt` is @updatedAt, so an empty-looking update still moves it.
        //
        // The user link is written ONLY when one is supplied. `userId ?? null`
        // here — the obvious spelling, and what this first did — un-identified
        // the visitor on the next anonymous page view after login, because on a
        // blog almost every request that follows sign-in carries no JWT. That is
        // the opposite of the session rule a few lines down, where absence must
        // clear the value; the two look alike and mean opposite things.
        update: {
          ...data.userId ? { userId: data.userId } : {},
          ...data.countNewSession ? { sessionCount: { increment: 1 } } : {}
        },
        create: toVisitorCreateAttributes(data)
      });
      return ok(visitor);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
  async upsertSession(data) {
    try {
      const attributes = toSessionAttributes(data);
      const session = await prisma.analyticsSession.upsert({
        where: { sessionId: data.sessionId },
        update: attributes,
        create: { ...attributes, sessionId: data.sessionId }
      });
      return ok(session);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
  async createEvent(data) {
    try {
      const event = await prisma.analyticsEvent.create({
        data: {
          sessionId: data.sessionId,
          eventType: data.eventType,
          path: data.path,
          ...toEventAttributes(data),
          payload: data.payload ?? null
        }
      });
      return ok(event);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
  async findSessionBySessionId(sessionId) {
    try {
      return ok(await prisma.analyticsSession.findUnique({ where: { sessionId } }));
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
  async findVisitorByVisitorId(visitorId) {
    try {
      return ok(await prisma.analyticsVisitor.findUnique({ where: { visitorId } }));
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
  async linkSessionsToUser(data) {
    try {
      const { count } = await prisma.analyticsSession.updateMany({
        where: sessionsToClaim(data),
        data: { userId: data.userId }
      });
      return ok(count);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
  async deleteVisitorData(visitorId) {
    try {
      const { count } = await prisma.analyticsVisitor.deleteMany({ where: { visitorId } });
      return ok(count);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
  async deleteDataForUser(userId) {
    try {
      const { count } = await prisma.analyticsVisitor.deleteMany({ where: { userId } });
      return ok(count);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
  async purgeEventsOlderThan(cutoff, batchSize) {
    return this.purgeBatch(
      (ids) => prisma.analyticsEvent.deleteMany({ where: { id: { in: ids } } }),
      () => prisma.analyticsEvent.findMany({
        where: { occurredAt: { lt: cutoff } },
        select: { id: true },
        take: batchSize
      })
    );
  }
  async purgeSessionsOlderThan(cutoff, batchSize) {
    return this.purgeBatch(
      (ids) => prisma.analyticsSession.deleteMany({ where: { id: { in: ids } } }),
      () => prisma.analyticsSession.findMany({
        where: { startedAt: { lt: cutoff } },
        select: { id: true },
        take: batchSize
      })
    );
  }
  async purgeVisitorsInactiveSince(cutoff, batchSize) {
    return this.purgeBatch(
      (ids) => prisma.analyticsVisitor.deleteMany({ where: { id: { in: ids } } }),
      () => prisma.analyticsVisitor.findMany({
        where: { lastSeenAt: { lt: cutoff } },
        select: { id: true },
        take: batchSize
      })
    );
  }
  async findPagesRead(query) {
    try {
      const events = await prisma.analyticsEvent.findMany({
        where: {
          session: { visitorId: query.visitorId },
          // A reading measurement, not merely a request. `durationMs` is only
          // written by page_exit, so its presence is what separates "read" from
          // "loaded and abandoned".
          durationMs: { not: null },
          ...query.cursor ? { occurredAt: { lt: query.cursor } } : {}
        },
        orderBy: { occurredAt: "desc" },
        take: query.limit
      });
      return ok(events);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
  async findVisits(visitorId, limit) {
    try {
      const sessions = await prisma.analyticsSession.findMany({
        where: { visitorId },
        orderBy: { startedAt: "desc" },
        take: limit
      });
      return ok(sessions);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
  async findVisitorsByUserId(userId, limit) {
    try {
      const visitors = await prisma.analyticsVisitor.findMany({
        where: { userId },
        orderBy: { lastSeenAt: "desc" },
        take: limit
      });
      return ok(visitors);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
  /**
   * Select-then-delete rather than a single `deleteMany` with the date filter.
   *
   * `deleteMany` has no LIMIT in Prisma, so on a table with months of backlog it
   * would take one enormous lock and hold it for the length of the delete. A
   * bounded id list keeps each statement short and the table available; the cron
   * calls back until a pass deletes nothing.
   */
  async purgeBatch(remove, find) {
    try {
      const rows = await find();
      if (rows.length === 0) {
        return ok(0);
      }
      const { count } = await remove(rows.map((row) => row.id));
      return ok(count);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
};
function sessionsToClaim(data) {
  if (data.backfillEarlierSessions) {
    return { visitorId: data.visitorId, userId: null };
  }
  return data.sessionId === null ? { sessionId: "" } : { sessionId: data.sessionId };
}

// src/infra/database/prisma/utils/prisma-error-mapper.ts
var import_client2 = require("@prisma/client");

// src/common/utils/safe-lookup.ts
function safeLookup(table, key) {
  return Object.hasOwn(table, key) ? table[key] : void 0;
}

// src/infra/database/prisma/utils/prisma-error-mapper.ts
var PrismaErrorMapper = class {
  constructor(errorMapping) {
    this.errorMapping = errorMapping;
  }
  errorMapping;
  map(error) {
    if (error instanceof AppError) {
      return error;
    }
    if (error instanceof import_client2.Prisma.PrismaClientKnownRequestError) {
      const errorFactory = safeLookup(this.errorMapping, error.code);
      if (errorFactory) {
        return errorFactory(error);
      }
    }
    return new DatabaseQueryError(error);
  }
};

// src/common/messages/errors/system.ts
var SYSTEM_ERRORS = {
  ASYNC_LOCAL_STORAGE_NOT_INITIALIZED: {
    code: "ASYNC_LOCAL_STORAGE_NOT_INITIALIZED",
    message: "Async Local Storage is not initialized."
  }
};

// src/common/errors/system-error.ts
var SystemError = class extends AppError {
  // eslint-disable-next-line @typescript-eslint/no-useless-constructor
  constructor(detail, type) {
    super(detail, type);
  }
};

// src/infra/logger/errors/async-local-storage-not-initialized-error.ts
var AsyncLocalStorageNotInitializedError = class extends SystemError {
  constructor() {
    super(SYSTEM_ERRORS.ASYNC_LOCAL_STORAGE_NOT_INITIALIZED, "INTERNAL_SERVER_ERROR" /* INTERNAL_SERVER_ERROR */);
  }
};

// src/infra/database/prisma/helpers/database-context.ts
var DatabaseContext = class {
  constructor(prisma2 = prisma) {
    this.prisma = prisma2;
  }
  prisma;
  get client() {
    const prismaTx = asyncLocalStorage.getStore()?.prismaTransaction;
    return prismaTx ?? this.prisma;
  }
  /**
   * Executes a callback function within a database transaction.
   *
   * This method provides automatic transaction management with the following features:
   * - **Nested transaction support**: If already in a transaction, reuses the existing one
   * - **Automatic rollback**: Rolls back on errors
   * - **Context propagation**: Transaction context is available to all nested calls
   *
   * @template T - The return type of the callback function
   * @param callback - The async function to execute within the transaction
   * @param options - Optional transaction configuration
   * @param options.isolationLevel - The isolation level for the transaction (e.g., 'ReadCommitted', 'Serializable')
   * @param options.maxWait - Maximum time to wait for a transaction slot (in milliseconds)
   * @param options.timeout - Maximum time for the transaction to complete (in milliseconds)
   *
   * @returns A promise that resolves with the callback's return value
   *
   * @throws {AsyncLocalStorageNotInitializedError} When AsyncLocalStorage is not properly initialized
   * @throws {Error} Any error thrown by the callback will cause a rollback and be re-thrown
   * @remarks
   * - When nested, the inner transaction options are ignored and the outer transaction is reused
   * - All database operations within the callback should use `db.client` to participate in the transaction
   * - The transaction will automatically commit if the callback completes successfully
   * - The transaction will automatically rollback if the callback throws an error
   */
  async runInTransaction(callback, options) {
    const store = asyncLocalStorage.getStore();
    if (!store) {
      throw new AsyncLocalStorageNotInitializedError();
    }
    if (store.prismaTransaction) {
      return await callback();
    }
    return await this.prisma.$transaction(async (tx) => {
      return await asyncLocalStorage.run(
        {
          ...store,
          prismaTransaction: tx
        },
        callback
      );
    }, options);
  }
};

// src/modules/auth/repositories/prisma-authentication-audit.repository.ts
var PrismaAuthenticationAuditRepository = class {
  constructor(dbContext = new DatabaseContext()) {
    this.dbContext = dbContext;
  }
  dbContext;
  async create(data) {
    try {
      const audit = await this.dbContext.client.authenticationAudit.create({ data: toAuditRow(data) });
      return ok(audit);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
  async deleteOlderThan(cutoff, batchSize) {
    try {
      const old = await this.dbContext.client.authenticationAudit.findMany({
        where: { createdAt: { lt: cutoff } },
        select: { id: true },
        orderBy: { createdAt: "asc" },
        take: batchSize
      });
      const { count } = await this.dbContext.client.authenticationAudit.deleteMany({
        where: { id: { in: old.map(({ id }) => id) } }
      });
      return ok(count);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
};
function toAuditRow(data) {
  return {
    status: data.status,
    userId: data.userId ?? null,
    ipAddress: data.ipAddress ?? null,
    remotePort: data.remotePort ?? null,
    userAgent: data.userAgent ?? null,
    origin: data.origin ?? null
  };
}

// src/modules/auth/services/login-data-retention.service.ts
var import_ms4 = __toESM(require("ms"));
var KEEP_LOGIN_RECORDS_MS = (0, import_ms4.default)("184d");
var BATCH_SIZE = OUTBOX_CONSTANTS.RETENTION.BATCH_SIZE;
var BUDGET_MS = OUTBOX_CONSTANTS.RETENTION.BUDGET_MS;
var LoginDataRetention = class {
  constructor(audits, users, runtime = {}) {
    this.audits = audits;
    this.users = users;
    this.runtime = runtime;
  }
  audits;
  users;
  runtime;
  resolveLoopControls() {
    return {
      monotonic: this.runtime.monotonicMs ?? (() => performance.now()),
      budgetMs: this.runtime.budgetMs ?? BUDGET_MS,
      pauseMs: this.runtime.pauseMs ?? 0,
      sleepFn: this.runtime.sleepFn ?? ((delay) => new Promise((r) => setTimeout(r, delay)))
    };
  }
  async pauseIfAllowed(lastBatch, pauseMs, elapsedMs, budgetMs, sleepFn) {
    if (lastBatch === BATCH_SIZE && pauseMs > 0 && elapsedMs < budgetMs) {
      await sleepFn(pauseMs);
    }
  }
  async eraseOldLoginRecords() {
    const cutoff = new Date(Date.now() - KEEP_LOGIN_RECORDS_MS);
    const { monotonic, budgetMs, pauseMs, sleepFn } = this.resolveLoopControls();
    const startedAt = monotonic();
    let total = 0;
    let lastBatch = BATCH_SIZE;
    while (lastBatch === BATCH_SIZE && (total === 0 || monotonic() - startedAt < budgetMs)) {
      const deleted = await this.audits.deleteOlderThan(cutoff, BATCH_SIZE);
      if (isErr(deleted)) throw deleted.error;
      lastBatch = deleted.value;
      total += lastBatch;
      await this.pauseIfAllowed(lastBatch, pauseMs, monotonic() - startedAt, budgetMs, sleepFn);
    }
    logger.info({ deleted: total }, "Registros de login com mais de 6 meses apagados");
  }
  async clearExpiredResetLinks() {
    const cleared = await this.users.clearExpiredResetTokens(/* @__PURE__ */ new Date());
    if (isErr(cleared)) throw cleared.error;
    logger.info({ cleared: cleared.value }, "Links de redefini\xE7\xE3o de senha vencidos apagados");
  }
};

// src/common/errors/domain-error.ts
var DomainError = class extends AppError {
  // eslint-disable-next-line @typescript-eslint/no-useless-constructor
  constructor(detail, type, failureMode, telemetryReason) {
    super(detail, type, failureMode, telemetryReason);
  }
};

// src/common/messages/errors/users.ts
var USER_ERRORS = {
  NOT_FOUND: {
    code: "USER_NOT_FOUND",
    message: "Usu\xE1rio n\xE3o encontrado."
  },
  ALREADY_EXISTS: {
    code: "USER_ALREADY_EXISTS",
    message: "Usu\xE1rio j\xE1 existe !"
  },
  NOT_CREATED: {
    code: "USER_NOT_CREATED",
    message: "Falha ao criar o usu\xE1rio."
  },
  NOT_FOUND_FOR_PASSWORD_RESET: {
    code: "USER_NOT_FOUND_FOR_PASSWORD_RESET",
    message: "Se o usu\xE1rio existir, voc\xEA receber\xE1 um e-mail com instru\xE7\xF5es para redefinir a senha."
  }
};

// src/modules/users/errors/user-already-exists-error.ts
var UserAlreadyExistsError = class extends DomainError {
  constructor() {
    super(USER_ERRORS.ALREADY_EXISTS, "CONFLICT" /* CONFLICT */);
  }
};

// src/modules/users/errors/user-not-found-error.ts
var UserNotFoundError = class extends DomainError {
  constructor() {
    super(USER_ERRORS.NOT_FOUND, "NOT_FOUND" /* NOT_FOUND */);
  }
};

// src/modules/users/repositories/errors/users-prisma-error-mapping.ts
var usersPrismaErrorMapping = {
  P2002: () => new UserAlreadyExistsError(),
  // Unique constraint violation (create)
  P2025: () => new UserNotFoundError()
  // Record not found (delete/update)
};

// src/common/constants/pagination.ts
var USERS_PAGE_SIZE = 20;

// src/modules/users/repositories/prisma-users.repository.ts
var PrismaUsersRepository = class {
  constructor(errorMapper, dbContext = new DatabaseContext()) {
    this.errorMapper = errorMapper;
    this.dbContext = dbContext;
  }
  errorMapper;
  dbContext;
  async create(data) {
    try {
      const user = await this.dbContext.client.user.create({
        data: {
          name: data.name,
          email: data.email,
          cpf: data.cpf,
          username: data.username,
          passwordHash: data.passwordHash,
          role: data.role
        }
      });
      return ok(user);
    } catch (error) {
      return err(this.errorMapper.map(error));
    }
  }
  async findBy(where) {
    try {
      const conditions = buildLookupConditions(where);
      if (conditions.length === 0) {
        return ok(null);
      }
      const user = await this.dbContext.client.user.findFirst({
        where: conditions.length === 1 ? conditions[0] : { OR: conditions }
      });
      return ok(user);
    } catch (error) {
      return err(this.errorMapper.map(error));
    }
  }
  async findByToken({ token }) {
    try {
      const user = await this.dbContext.client.user.findFirst({
        where: {
          token
        }
      });
      return ok(user);
    } catch (error) {
      return err(this.errorMapper.map(error));
    }
  }
  async clearExpiredResetTokens(now) {
    try {
      const cleared = await this.dbContext.client.$executeRaw`
        UPDATE users SET token = NULL, token_expires_at = NULL
         WHERE token IS NOT NULL AND token_expires_at <= ${now.toISOString()}::timestamptz AT TIME ZONE 'UTC'`;
      return ok(cleared);
    } catch (error) {
      return err(this.errorMapper.map(error));
    }
  }
  async list() {
    try {
      const users = await this.dbContext.client.user.findMany();
      return ok(users);
    } catch (error) {
      return err(this.errorMapper.map(error));
    }
  }
  async search(query, page) {
    try {
      const users = await this.dbContext.client.user.findMany({
        where: {
          name: {
            contains: query,
            mode: "insensitive"
          }
        },
        skip: (page - 1) * USERS_PAGE_SIZE,
        take: USERS_PAGE_SIZE
      });
      return ok(users);
    } catch (error) {
      return err(this.errorMapper.map(error));
    }
  }
  async update(publicId, data) {
    return await this.applyUpdate(publicId, data);
  }
  async updatePassword(publicId, data) {
    return await this.applyUpdate(publicId, data);
  }
  /**
   * The two public methods stay separate because the CONTRACTS differ — one
   * accepts profile fields, the other only a password hash and its reset token,
   * and that distinction is what stops a caller from clearing a password
   * through the profile route. The write itself is the same statement, and
   * having written it twice is how the two drift apart.
   */
  async applyUpdate(publicId, data) {
    try {
      const user = await this.dbContext.client.user.update({
        where: { publicId },
        data
      });
      return ok(user);
    } catch (error) {
      return err(this.errorMapper.map(error));
    }
  }
  async delete(publicId) {
    try {
      const user = await this.dbContext.client.user.delete({
        where: {
          publicId
        }
      });
      return ok(user);
    } catch (error) {
      return err(this.errorMapper.map(error));
    }
  }
};
var USER_LOOKUP_FIELDS = ["id", "publicId", "email", "username", "cpf", "token"];
function buildLookupConditions(where) {
  return USER_LOOKUP_FIELDS.filter((field) => where[field] !== void 0).map((field) => ({ [field]: where[field] }));
}

// src/infra/outbox/factories/make-maintenance-deps.ts
function makeMaintenanceDeps(outboxRepository, processor, marketing2) {
  return {
    processor,
    maintenance: new OutboxMaintenance(outboxRepository),
    analyticsRetention: new AnalyticsRetention(new PrismaAnalyticsRepository()),
    loginData: new LoginDataRetention(
      new PrismaAuthenticationAuditRepository(),
      new PrismaUsersRepository(new PrismaErrorMapper(usersPrismaErrorMapping))
    ),
    marketing: { sweep: () => marketing2.queue.sweep(), eraseFinished: () => marketing2.eraseFinished() }
  };
}

// src/infra/mail/templates/contact-user/contact-user-subject-text.ts
function contactUserSubjectTextTemplate(name) {
  const trimmed2 = name.trim();
  return trimmed2 ? `Boas-vindas ao ApologetIA, ${trimmed2}!` : "Boas-vindas ao ApologetIA";
}

// src/infra/mail/templates/contact-user/contact-user-text.ts
function contactUserTextTemplate(name) {
  return `
            Gra\xE7a e paz, ${name}! 
            Recebemos sua mensagem. \xC9 uma honra que voc\xEA esteja se conectando conosco!
            Voc\xEA ser\xE1 adicionado \xE0 nossa lista de e-mails para receber atualiza\xE7\xF5es, 
            recursos e inspira\xE7\xE3o para lhe auxiliar na sua jornada.
        `;
}

// src/infra/mail/staff-subject.ts
var CATEGORY_TAGS = {
  decisao: "[Decis\xE3o]",
  contato: "[Contato]",
  "busca-igreja": "[Busca de Igreja]"
};
function collapseSingleLine(value) {
  return value.replaceAll(/[\r\n\t]+/g, " ").replaceAll(/\s{2,}/g, " ").trim();
}
function formatProtocolCode(eventPublicId) {
  if (!eventPublicId) return void 0;
  const alnum = eventPublicId.replaceAll(/[^a-zA-Z0-9]/g, "").toUpperCase();
  if (!alnum) return void 0;
  return alnum.slice(-6);
}
function formatPersonDisplayName(name, lastName) {
  return collapseSingleLine([name, lastName ?? ""].filter(Boolean).join(" "));
}
function buildStaffSubject(category, descriptor, eventPublicId) {
  const tag = CATEGORY_TAGS[category];
  const cleanDescriptor = collapseSingleLine(descriptor);
  const code = formatProtocolCode(eventPublicId);
  const suffix = code ? ` \u2014 #${code}` : "";
  return cleanDescriptor ? `${tag} ${cleanDescriptor}${suffix}` : `${tag}${suffix}`;
}

// src/infra/mail/templates/contact-staff/contact-staff-subject-text.ts
function contactStaffSubjectTextTemplate(displayName, eventPublicId) {
  return buildStaffSubject("contato", displayName?.trim() || "Novo formul\xE1rio enviado", eventPublicId);
}

// src/infra/mail/templates/contact-staff/contact-staff-text.ts
function contactStaffTextTemplate(name, email, ipAddress, phone) {
  const phoneSection = phone ? `
Telefone: ${phone}` : "";
  const ipSection = ipAddress ? `
IP de origem: ${ipAddress}` : "";
  return `
            ${name} <${email}> enviou um formul\xE1rio.${phoneSection}${ipSection}
        `;
}

// src/infra/mail/templates/react/apologetia-welcome.tsx
var import_components2 = require("@react-email/components");

// src/infra/mail/templates/react/apologetia-layout.tsx
var import_components = require("@react-email/components");
var import_jsx_runtime = require("react/jsx-runtime");
var APOLOGETIA_FONT = "'DM Sans', Arial, Helvetica, sans-serif";
var APOLOGETIA_COLORS = {
  navy: "#0d2b5c",
  navyDark: "#081c3a",
  orange: "#c2410c",
  orangeLight: "#fb923c",
  canvas: "#eaf1fa",
  warmBg: "#fff7ed",
  cardBg: "#f7f9fc",
  text: "#334155",
  muted: "#475569",
  lightText: "#e2e8f0"
};
var APOLOGETIA_SECTION_SIDE_PADDING = {
  paddingLeft: "14px",
  paddingRight: "14px"
};
var APOLOGETIA_BUTTON_BASE = {
  display: "block",
  width: "100%",
  boxSizing: "border-box",
  textAlign: "center",
  color: "#ffffff",
  fontSize: "16px",
  fontWeight: 700,
  borderRadius: "10px",
  padding: "15px 20px",
  textDecoration: "none"
};
var DESKTOP_ENHANCEMENT_CSS = `
@media only screen and (min-width: 600px) {
  .ap-body { padding: 24px 16px !important; }
  .ap-container { border-radius: 14px !important; }
  .ap-hero { padding: 36px 32px !important; }
  .ap-section { padding-left: 32px !important; padding-right: 32px !important; }
  .ap-card { padding: 22px 24px !important; }
  .ap-band { padding: 24px 32px !important; }
  .ap-footer { padding: 20px 32px 24px !important; }
}
`;
function LogoHeader({ baseUrl }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_components.Section, { style: { padding: "18px 16px 14px", textAlign: "center" }, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_components.Link, { href: `${baseUrl}/`, style: { textDecoration: "none" }, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
    import_components.Img,
    {
      src: `${baseUrl}/apologetia.png`,
      width: "210",
      height: "66",
      alt: "ApologetIA",
      style: { display: "block", margin: "0 auto", border: 0, width: "210px", maxWidth: "100%", height: "auto" }
    }
  ) }) });
}
function FaithTechBand({ baseUrl }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_components.Section, { className: "ap-band", style: { backgroundColor: APOLOGETIA_COLORS.navyDark, padding: "24px 16px" }, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
      import_components.Img,
      {
        src: `${baseUrl}/faithtech-white.png`,
        width: "120",
        alt: "FaithTech",
        style: { display: "block", border: 0, width: "120px", height: "auto", marginBottom: "12px" }
      }
    ),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
      import_components.Text,
      {
        style: {
          margin: 0,
          fontFamily: APOLOGETIA_FONT,
          fontSize: "14px",
          lineHeight: "22px",
          color: APOLOGETIA_COLORS.lightText
        },
        children: [
          "O ApologetIA \xE9 um projeto de evangelismo digital desenvolvido em parceria com a",
          " ",
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_components.Link,
            {
              href: "https://faithtech.com/communities/rio---niteroi",
              style: { color: APOLOGETIA_COLORS.orangeLight, textDecoration: "underline" },
              children: "FaithTech Rio de Janeiro"
            }
          ),
          "."
        ]
      }
    )
  ] });
}
function normalizeAssetsBaseUrl(url) {
  let end = url.length;
  while (end > 0 && url.codePointAt(end - 1) === 47) {
    end -= 1;
  }
  return url.slice(0, end);
}
function ApologetiaEmailShell({
  previewText,
  heroTitle,
  heroSubtitle,
  assetsBaseUrl,
  children,
  footer
}) {
  const baseUrl = normalizeAssetsBaseUrl(assetsBaseUrl);
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_components.Html, { lang: "pt-BR", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_components.Head, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("meta", { name: "viewport", content: "width=device-width, initial-scale=1.0" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: DESKTOP_ENHANCEMENT_CSS })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_components.Preview, { children: previewText }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
      import_components.Body,
      {
        className: "ap-body",
        style: {
          margin: 0,
          padding: 0,
          backgroundColor: APOLOGETIA_COLORS.canvas,
          fontFamily: APOLOGETIA_FONT
        },
        children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          import_components.Container,
          {
            className: "ap-container",
            style: {
              maxWidth: "600px",
              width: "100%",
              margin: "0 auto",
              backgroundColor: "#ffffff",
              borderRadius: 0,
              overflow: "hidden"
            },
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(LogoHeader, { baseUrl }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
                import_components.Section,
                {
                  className: "ap-hero",
                  style: {
                    backgroundColor: APOLOGETIA_COLORS.navy,
                    borderTop: `4px solid ${APOLOGETIA_COLORS.orange}`,
                    padding: "28px 16px",
                    textAlign: "center"
                  },
                  children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                      import_components.Text,
                      {
                        style: { margin: "0 0 8px", fontSize: "26px", lineHeight: "32px", fontWeight: 700, color: "#ffffff" },
                        children: heroTitle
                      }
                    ),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_components.Text, { style: { margin: 0, fontSize: "16px", lineHeight: "24px", color: APOLOGETIA_COLORS.lightText }, children: heroSubtitle })
                  ]
                }
              ),
              children,
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(FaithTechBand, { baseUrl }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_components.Section, { className: "ap-footer", style: { padding: "20px 16px 28px", textAlign: "center" }, children: footer })
            ]
          }
        )
      }
    )
  ] });
}

// src/infra/mail/templates/react/apologetia-welcome.tsx
var import_jsx_runtime2 = require("react/jsx-runtime");
var STARTER_ARTICLES = [
  {
    slug: "deus-existe",
    title: "Deus existe?",
    summary: "Existem raz\xF5es para acreditar na exist\xEAncia de Deus?"
  },
  {
    slug: "se-deus-e-bom-por-que-existe-o-mal",
    title: "Se Deus \xE9 bom, por que o mal existe?",
    summary: "Como conciliar a bondade de Deus com o sofrimento humano?"
  },
  {
    slug: "todos-os-caminhos-levam-a-deus",
    title: "Todos os caminhos levam a Deus?",
    summary: "O que torna a mensagem de Jesus diferente das demais religi\xF5es?"
  }
];
var BODY_TEXT_STYLE = {
  margin: "0 0 16px",
  fontFamily: APOLOGETIA_FONT,
  fontSize: "16px",
  lineHeight: "26px",
  color: APOLOGETIA_COLORS.text
};
function DecisionCallout() {
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_components2.Section, { className: "ap-section", style: { ...APOLOGETIA_SECTION_SIDE_PADDING, paddingBottom: "24px" }, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
    import_components2.Section,
    {
      className: "ap-card",
      style: {
        backgroundColor: APOLOGETIA_COLORS.warmBg,
        borderLeft: `4px solid ${APOLOGETIA_COLORS.orange}`,
        borderRadius: "10px",
        padding: "18px 16px"
      },
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          import_components2.Text,
          {
            style: {
              margin: "0 0 8px",
              fontSize: "17px",
              lineHeight: "24px",
              fontWeight: 700,
              color: APOLOGETIA_COLORS.navy
            },
            children: "Que alegria saber da sua decis\xE3o por Jesus!"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_components2.Text, { style: { margin: 0, fontSize: "15px", lineHeight: "24px", color: APOLOGETIA_COLORS.text }, children: "Nossa equipe recebeu seu contato e ter\xE1 imenso prazer em caminhar com voc\xEA nessa nova jornada. Se quiser conversar agora, basta responder a este e-mail." })
      ]
    }
  ) });
}
function WelcomeIntro({ greeting }) {
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
    import_components2.Section,
    {
      className: "ap-section",
      style: { ...APOLOGETIA_SECTION_SIDE_PADDING, paddingTop: "28px", paddingBottom: "12px" },
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          import_components2.Text,
          {
            style: {
              margin: "0 0 16px",
              fontSize: "20px",
              lineHeight: "28px",
              fontWeight: 700,
              color: APOLOGETIA_COLORS.navy
            },
            children: greeting
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_components2.Text, { style: BODY_TEXT_STYLE, children: "Voc\xEA j\xE1 se perguntou se existe um prop\xF3sito para a vida, se a ci\xEAncia e a f\xE9 s\xE3o compat\xEDveis ou se h\xE1 raz\xF5es para acreditar em Deus?" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_components2.Text, { style: BODY_TEXT_STYLE, children: [
          "O ",
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("strong", { style: { color: APOLOGETIA_COLORS.navy }, children: "ApologetIA" }),
          " nasceu para ajudar pessoas como voc\xEA a explorar essas e outras grandes quest\xF5es da exist\xEAncia humana \xE0 luz da B\xEDblia, da ci\xEAncia, da filosofia e da raz\xE3o."
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_components2.Text, { style: BODY_TEXT_STYLE, children: "Queremos oferecer um espa\xE7o onde voc\xEA possa fazer perguntas, examinar argumentos, compartilhar suas d\xFAvidas e conhecer mais profundamente a mensagem de Jesus Cristo." })
      ]
    }
  );
}
function StarterArticles({ baseUrl }) {
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
    import_components2.Section,
    {
      className: "ap-section",
      style: { ...APOLOGETIA_SECTION_SIDE_PADDING, paddingTop: "8px", paddingBottom: "28px" },
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          import_components2.Heading,
          {
            as: "h2",
            style: { margin: "0 0 12px", fontSize: "22px", lineHeight: "28px", color: APOLOGETIA_COLORS.navy },
            children: "Por onde come\xE7ar?"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_components2.Text, { style: BODY_TEXT_STYLE, children: "Selecionamos tr\xEAs artigos para voc\xEA iniciar essa reflex\xE3o." }),
        STARTER_ARTICLES.map((article) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_components2.Section, { style: { paddingBottom: "16px" }, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
          import_components2.Section,
          {
            className: "ap-card",
            style: {
              backgroundColor: APOLOGETIA_COLORS.cardBg,
              borderLeft: `4px solid ${APOLOGETIA_COLORS.orange}`,
              borderRadius: "10px",
              padding: "18px 16px"
            },
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                import_components2.Link,
                {
                  href: `${baseUrl}/artigo/${article.slug}`,
                  style: {
                    fontSize: "17px",
                    lineHeight: "24px",
                    fontWeight: 700,
                    color: APOLOGETIA_COLORS.navy,
                    textDecoration: "underline"
                  },
                  children: article.title
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_components2.Text, { style: { margin: "6px 0 0", fontSize: "15px", lineHeight: "23px", color: APOLOGETIA_COLORS.muted }, children: article.summary })
            ]
          }
        ) }, article.slug)),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_components2.Section, { style: { paddingTop: "6px" }, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          import_components2.Button,
          {
            href: `${baseUrl}/artigos`,
            style: { ...APOLOGETIA_BUTTON_BASE, backgroundColor: APOLOGETIA_COLORS.orange },
            children: "Explorar todos os artigos"
          }
        ) })
      ]
    }
  );
}
function CommunityAndChurch({ baseUrl }) {
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_components2.Section, { className: "ap-section", style: { ...APOLOGETIA_SECTION_SIDE_PADDING, paddingBottom: "24px" }, children: [
    /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_components2.Section, { style: { paddingBottom: "20px" }, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
      import_components2.Section,
      {
        className: "ap-card",
        style: {
          backgroundColor: APOLOGETIA_COLORS.warmBg,
          borderRadius: "12px",
          padding: "22px 18px"
        },
        children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            import_components2.Heading,
            {
              as: "h2",
              style: { margin: "0 0 10px", fontSize: "20px", lineHeight: "26px", color: APOLOGETIA_COLORS.navy },
              children: "Vamos continuar essa conversa?"
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_components2.Text, { style: BODY_TEXT_STYLE, children: [
            "Conhe\xE7a a comunidade ",
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("strong", { style: { color: APOLOGETIA_COLORS.navy }, children: "PensoEAcredito" }),
            ", no Reddit, e participe de conversas respeitosas sobre f\xE9, ci\xEAncia e a mensagem de Jesus."
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            import_components2.Button,
            {
              href: "https://www.reddit.com/r/PensoEAcredito/",
              style: { ...APOLOGETIA_BUTTON_BASE, backgroundColor: APOLOGETIA_COLORS.navy, fontSize: "15px" },
              children: "Participar do r/PensoEAcredito"
            }
          )
        ]
      }
    ) }),
    /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
      import_components2.Section,
      {
        className: "ap-card",
        style: { backgroundColor: APOLOGETIA_COLORS.canvas, borderRadius: "12px", padding: "22px 18px" },
        children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            import_components2.Heading,
            {
              as: "h2",
              style: { margin: "0 0 10px", fontSize: "20px", lineHeight: "26px", color: APOLOGETIA_COLORS.navy },
              children: "Procurando uma igreja perto de voc\xEA?"
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_components2.Text, { style: BODY_TEXT_STYLE, children: "A f\xE9 crist\xE3 tamb\xE9m \xE9 vivida em comunidade. Encontre igrejas pr\xF3ximas \xE0 sua localiza\xE7\xE3o para caminhar junto." }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            import_components2.Button,
            {
              href: `${baseUrl}/encontre-uma-igreja`,
              style: { ...APOLOGETIA_BUTTON_BASE, backgroundColor: APOLOGETIA_COLORS.navy, fontSize: "15px" },
              children: "Encontrar uma igreja"
            }
          )
        ]
      }
    )
  ] });
}
function WelcomeFooter({ baseUrl, replyToEmail }) {
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_components2.Text, { style: { margin: 0, fontSize: "13px", lineHeight: "20px", color: APOLOGETIA_COLORS.muted }, children: [
    "Voc\xEA recebeu este e-mail porque entrou em contato pelo site do ApologetIA.",
    replyToEmail ? ` Para responder ou solicitar a remo\xE7\xE3o dos seus dados, escreva para ${replyToEmail}. ` : " ",
    /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_components2.Link, { href: `${baseUrl}/privacidade`, style: { color: APOLOGETIA_COLORS.navy, textDecoration: "underline" }, children: "Pol\xEDtica de privacidade" })
  ] });
}
function ApologetiaWelcomeEmail({
  name,
  decisaoPorCristo,
  assetsBaseUrl,
  replyToEmail
}) {
  const baseUrl = normalizeAssetsBaseUrl(assetsBaseUrl);
  const trimmedName = name.trim();
  const greeting = trimmedName ? `Ol\xE1, ${trimmedName}!` : "Ol\xE1, boas-vindas!";
  const heroSubtitle = decisaoPorCristo ? "Recebemos seu contato com muita alegria!" : "Recebemos o seu contato!";
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
    ApologetiaEmailShell,
    {
      previewText: "Explore as grandes quest\xF5es da vida, descubra as raz\xF5es da f\xE9 crist\xE3 e participe dessa conversa.",
      heroTitle: "Que bom ter voc\xEA aqui!",
      heroSubtitle,
      assetsBaseUrl: baseUrl,
      footer: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(WelcomeFooter, { baseUrl, replyToEmail }),
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(WelcomeIntro, { greeting }),
        decisaoPorCristo && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(DecisionCallout, {}),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(StarterArticles, { baseUrl }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(CommunityAndChurch, { baseUrl }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
          import_components2.Section,
          {
            className: "ap-section",
            style: { ...APOLOGETIA_SECTION_SIDE_PADDING, paddingTop: "4px", paddingBottom: "32px" },
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_components2.Text, { style: BODY_TEXT_STYLE, children: "Esperamos que, ao longo dessa caminhada, voc\xEA encontre respostas para suas perguntas e descubra a esperan\xE7a, o amor e o sentido de vida que encontramos em Jesus Cristo." }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_components2.Text, { style: { margin: 0, fontSize: "16px", lineHeight: "26px", color: APOLOGETIA_COLORS.text }, children: [
                "Um abra\xE7o,",
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("br", {}),
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("strong", { style: { color: APOLOGETIA_COLORS.navy }, children: "Equipe ApologetIA" })
              ] })
            ]
          }
        )
      ]
    }
  );
}

// src/infra/mail/templates/react/apologetia-staff-notification.tsx
var import_components3 = require("@react-email/components");
var import_jsx_runtime3 = require("react/jsx-runtime");
var ROW_STYLE = {
  margin: "0 0 12px",
  fontFamily: APOLOGETIA_FONT,
  fontSize: "15px",
  lineHeight: "24px",
  color: APOLOGETIA_COLORS.text,
  wordBreak: "break-word"
};
function DetailRow({ label, value, last = false }) {
  if (!value) return null;
  return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_components3.Text, { style: last ? { ...ROW_STYLE, margin: 0 } : ROW_STYLE, children: [
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("strong", { style: { color: APOLOGETIA_COLORS.navy }, children: `${label}:` }),
    " ",
    value
  ] });
}
function StaffDetailsCard({
  fullName,
  email,
  phone,
  location,
  ipAddress,
  decisaoPorCristo
}) {
  const locationDisplay = decisaoPorCristo || location ? location || "n\xE3o informado" : void 0;
  return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(import_components3.Section, { style: { paddingBottom: "24px" }, children: /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
    import_components3.Section,
    {
      className: "ap-card",
      style: {
        backgroundColor: APOLOGETIA_COLORS.cardBg,
        borderLeft: `4px solid ${APOLOGETIA_COLORS.orange}`,
        borderRadius: "10px",
        padding: "20px 16px"
      },
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(DetailRow, { label: "Nome", value: fullName }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_components3.Text, { style: ROW_STYLE, children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("strong", { style: { color: APOLOGETIA_COLORS.navy }, children: "E-mail:" }),
          " ",
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            import_components3.Link,
            {
              href: `mailto:${email}`,
              style: { color: APOLOGETIA_COLORS.navy, textDecoration: "underline", wordBreak: "break-word" },
              children: email
            }
          )
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(DetailRow, { label: "Telefone", value: phone }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(DetailRow, { label: "Local", value: locationDisplay }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(DetailRow, { label: "Decis\xE3o por Cristo", value: decisaoPorCristo ? "Sim" : "N\xE3o", last: !ipAddress }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(DetailRow, { label: "IP de origem", value: ipAddress, last: true })
      ]
    }
  ) });
}
function ApologetiaStaffNotificationEmail({
  name,
  lastName,
  email,
  phone,
  location,
  ipAddress,
  decisaoPorCristo,
  assetsBaseUrl
}) {
  const fullName = `${name} ${lastName}`.trim();
  const heroTitle = decisaoPorCristo ? "Nova Decis\xE3o por Cristo!" : "Novo contato no ApologetIA";
  const heroSubtitle = decisaoPorCristo ? "Aten\xE7\xE3o pastoral: uma pessoa decidiu por Jesus pelo site." : "Um visitante preencheu o formul\xE1rio de contato do site.";
  return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
    ApologetiaEmailShell,
    {
      previewText: `${heroTitle} \u2014 ${fullName} (${email})`,
      heroTitle,
      heroSubtitle,
      assetsBaseUrl,
      footer: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(import_components3.Text, { style: { margin: 0, fontSize: "13px", lineHeight: "20px", color: APOLOGETIA_COLORS.muted }, children: "Notifica\xE7\xE3o interna autom\xE1tica enviada \xE0 equipe ApologetIA." }),
      children: /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
        import_components3.Section,
        {
          className: "ap-section",
          style: { ...APOLOGETIA_SECTION_SIDE_PADDING, paddingTop: "24px", paddingBottom: "32px" },
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              StaffDetailsCard,
              {
                fullName,
                email,
                phone,
                location,
                ipAddress,
                decisaoPorCristo
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              import_components3.Button,
              {
                href: `mailto:${email}`,
                style: { ...APOLOGETIA_BUTTON_BASE, backgroundColor: APOLOGETIA_COLORS.orange },
                children: `Responder para ${name.trim() || "o visitante"}`
              }
            )
          ]
        }
      )
    }
  );
}

// src/common/messages/errors/forms.ts
var INVALID_FORM_PAYLOAD_ERROR_FN = (fieldName) => ({
  code: "INVALID_FORM_PAYLOAD",
  message: fieldName ? `Payload do formul\xE1rio inv\xE1lido: campo '${fieldName}' possui valor inesperado.` : "Payload do formul\xE1rio inv\xE1lido: um ou mais campos possuem valores inesperados."
});

// src/modules/forms/errors/invalid-form-payload-error.ts
var InvalidFormPayloadError = class extends DomainError {
  constructor(fieldName) {
    super(INVALID_FORM_PAYLOAD_ERROR_FN(fieldName), "BAD_REQUEST" /* BAD_REQUEST */);
  }
};

// src/common/utils/phone.ts
var import_zod3 = __toESM(require("zod"));
var BRAZIL_AREA_CODES = new Set(
  [
    "11 12 13 14 15 16 17 18 19",
    "21 22 24 27 28",
    "31 32 33 34 35 37 38",
    "41 42 43 44 45 46 47 48 49",
    "51 53 54 55",
    "61 62 63 64 65 66 67 68 69",
    "71 73 74 75 77 79",
    "81 82 83 84 85 86 87 88 89",
    "91 92 93 94 95 96 97 98 99"
  ].join(" ").split(" ")
);
var MOBILE = /^\d{2}9\d{8}$/;
var LANDLINE = /^\d{2}[2-5]\d{7}$/;
var INVALID_PHONE_MESSAGE = "Telefone inv\xE1lido. Informe um n\xFAmero brasileiro com DDD.";
function normalizePhone(phone) {
  return phone.replace(/\D/g, "");
}
function isValidBrazilPhone(digits) {
  return BRAZIL_AREA_CODES.has(digits.slice(0, 2)) && (MOBILE.test(digits) || LANDLINE.test(digits));
}
function formatPhone(digits) {
  if (!isValidBrazilPhone(digits)) return digits;
  const split = digits.length - 4;
  return `(${digits.slice(0, 2)}) ${digits.slice(2, split)}-${digits.slice(split)}`;
}
var optionalPhoneSchema = import_zod3.default.string().transform(normalizePhone).refine((digits) => digits === "" || isValidBrazilPhone(digits), { message: INVALID_PHONE_MESSAGE }).transform((digits) => digits || void 0).optional();

// src/modules/forms/strategies/form-payload-fields.ts
function requireStringField(value, fieldName) {
  if (typeof value === "string") {
    return ok(value);
  }
  return err(new InvalidFormPayloadError(fieldName));
}
function optionalStringField(value, fieldName) {
  if (value === void 0 || value === null) return ok("");
  if (typeof value === "string") return ok(value);
  return err(new InvalidFormPayloadError(fieldName));
}
function optionalIpAddress(form) {
  return typeof form.ipAddress === "string" ? form.ipAddress : void 0;
}
function optionalPhone(form) {
  return typeof form.phone === "string" ? formatPhone(form.phone) : void 0;
}
function requireSubmitterIdentity(form) {
  const emailResult = requireStringField(form.email, "form.email");
  if (isErr(emailResult)) return emailResult;
  const nameResult = requireStringField(form.name, "form.name");
  if (isErr(nameResult)) return nameResult;
  return ok({ email: emailResult.value, name: nameResult.value });
}
async function buildUserMailJob(form, buildContent) {
  const identityResult = requireSubmitterIdentity(form);
  if (isErr(identityResult)) return identityResult;
  const { email, name } = identityResult.value;
  const { type, subject, message, html } = await buildContent({ email, name });
  return ok({
    subject,
    message,
    html,
    to: email,
    recipientKey: "user",
    channel: "brevo",
    context: { type, recipient: "user" }
  });
}
function resolveStaffRecipient(recipient) {
  const candidate = (recipient ?? env.STAFF_EMAIL ?? "").trim();
  return candidate || env.ADMIN_EMAIL;
}
function buildStaffMailJob(content, recipient = resolveStaffRecipient()) {
  return {
    to: recipient,
    recipientKey: "staff",
    channel: "cloudflare-worker",
    ...content.replyTo ? { replyTo: content.replyTo } : {},
    subject: content.subject,
    message: content.message,
    html: content.html,
    context: { type: content.type, recipient: "internal" }
  };
}
function extractContactStaffData(form) {
  const identityResult = requireSubmitterIdentity(form);
  if (isErr(identityResult)) return identityResult;
  const lastNameResult = optionalStringField(form.lastName, "form.lastName");
  if (isErr(lastNameResult)) return lastNameResult;
  return ok({
    ...identityResult.value,
    lastName: lastNameResult.value,
    phone: optionalPhone(form),
    ipAddress: optionalIpAddress(form)
  });
}

// src/modules/forms/strategies/contact-email.strategy.ts
var import_render = require("@react-email/render");
var import_react = __toESM(require("react"));
var ContactEmailStrategy = class {
  async buildUserEmail(form) {
    return buildUserMailJob(form, async ({ name }) => ({
      type: "contact",
      subject: contactUserSubjectTextTemplate(name),
      message: contactUserTextTemplate(name),
      html: await (0, import_render.render)(
        import_react.default.createElement(ApologetiaWelcomeEmail, {
          name,
          decisaoPorCristo: false,
          assetsBaseUrl: env.EMAIL_ASSETS_BASE_URL,
          replyToEmail: env.BREVO_REPLY_TO_EMAIL
        })
      )
    }));
  }
  async buildStaffEmail(form, eventPublicId) {
    const dataResult = extractContactStaffData(form);
    if (isErr(dataResult)) return dataResult;
    const { email, name, lastName, phone, ipAddress } = dataResult.value;
    const displayName = formatPersonDisplayName(name, lastName);
    return ok(
      buildStaffMailJob({
        type: "contact",
        replyTo: email,
        subject: contactStaffSubjectTextTemplate(displayName, eventPublicId),
        message: contactStaffTextTemplate(name, email, ipAddress, phone),
        html: await (0, import_render.render)(
          import_react.default.createElement(ApologetiaStaffNotificationEmail, {
            name,
            lastName,
            email,
            phone,
            ipAddress,
            decisaoPorCristo: false,
            assetsBaseUrl: env.EMAIL_ASSETS_BASE_URL
          })
        )
      })
    );
  }
};

// src/infra/mail/templates/decision-for-christ-user/decision-for-christ-user-subject-text.ts
function decisionForChristUserSubjectText() {
  return "Boas-vindas ao ApologetIA \u2014 Parab\xE9ns pela sua decis\xE3o por Cristo!";
}

// src/infra/mail/templates/decision-for-christ-user/decision-for-christ-user-text.ts
function decisionForChristUserTextTemplate(name) {
  return `
        Ol\xE1 ${name}, 
        \xC9 uma alegria saber que voc\xEA tomou uma decis\xE3o por Cristo.
        Em breve, nossa equipe entrar\xE1 em contato para acompanh\xE1-lo nessa nova jornada.
    `;
}

// src/infra/mail/templates/decision-for-christ-staff/decision-for-christ-staff-subject-text.ts
function decisionForChristStaffSubjectText(displayName, eventPublicId) {
  return buildStaffSubject("decisao", displayName?.trim() || "Nova decis\xE3o por Cristo registrada", eventPublicId);
}

// src/infra/mail/templates/decision-for-christ-staff/decision-for-christ-staff-text.ts
function decisionForChristStaffTextTemplate(name, email, ipAddress, phone) {
  const phoneSection = phone ? `
Telefone: ${phone}` : "";
  const ipSection = ipAddress ? `
IP de origem: ${ipAddress}` : "";
  return `
            ${name} <${email}> aceitou a Cristo.${phoneSection}${ipSection}
        `;
}

// src/modules/forms/strategies/decision-for-christ-email.strategy.ts
var import_render2 = require("@react-email/render");
var import_react2 = __toESM(require("react"));
var DecisionForChristEmailStrategy = class {
  async buildUserEmail(form) {
    return buildUserMailJob(form, async ({ name }) => ({
      type: "decision-for-Christ",
      subject: decisionForChristUserSubjectText(),
      message: decisionForChristUserTextTemplate(name),
      html: await (0, import_render2.render)(
        import_react2.default.createElement(ApologetiaWelcomeEmail, {
          name,
          decisaoPorCristo: true,
          assetsBaseUrl: env.EMAIL_ASSETS_BASE_URL,
          replyToEmail: env.BREVO_REPLY_TO_EMAIL
        })
      )
    }));
  }
  async buildStaffEmail(form, eventPublicId) {
    const identityResult = requireSubmitterIdentity(form);
    if (isErr(identityResult)) return identityResult;
    const lastNameResult = requireStringField(form.lastName, "form.lastName");
    if (isErr(lastNameResult)) return lastNameResult;
    const locationResult = optionalStringField(form.location, "form.location");
    if (isErr(locationResult)) return locationResult;
    const { email, name } = identityResult.value;
    const displayName = formatPersonDisplayName(name, lastNameResult.value);
    const ipAddress = optionalIpAddress(form);
    const phone = optionalPhone(form);
    const html = await renderDecisionStaffHtml({
      name,
      lastName: lastNameResult.value,
      email,
      phone,
      location: locationResult.value || void 0,
      ipAddress
    });
    return ok(
      buildStaffMailJob({
        type: "decision-for-Christ",
        replyTo: email,
        subject: decisionForChristStaffSubjectText(displayName, eventPublicId),
        message: decisionForChristStaffTextTemplate(name, email, ipAddress, phone),
        html
      })
    );
  }
};
function renderDecisionStaffHtml(props) {
  return (0, import_render2.render)(
    import_react2.default.createElement(ApologetiaStaffNotificationEmail, {
      ...props,
      decisaoPorCristo: true,
      assetsBaseUrl: env.EMAIL_ASSETS_BASE_URL
    })
  );
}

// src/modules/forms/strategies/form-submission-dispatch.strategy.ts
var FormSubmissionDispatchStrategy = class {
  constructor(staffRecipient) {
    this.staffRecipient = staffRecipient;
  }
  staffRecipient;
  async buildDispatch(event) {
    const payload = event.payload;
    const strategy = payload.decisaoPorCristo ? new DecisionForChristEmailStrategy() : new ContactEmailStrategy();
    const userJobResult = await strategy.buildUserEmail(payload);
    if (isErr(userJobResult)) {
      return userJobResult;
    }
    const staffJobResult = await strategy.buildStaffEmail(payload, event.publicId);
    if (isErr(staffJobResult)) {
      return staffJobResult;
    }
    const staffEmail = { ...staffJobResult.value, to: resolveStaffRecipient(this.staffRecipient) };
    return ok({ emails: [userJobResult.value, staffEmail] });
  }
};

// src/modules/churches/strategies/church-search-lead-dispatch.strategy.ts
var import_react3 = __toESM(require("react"));
var import_render3 = require("@react-email/render");

// src/infra/mail/templates/react/apologetia-church-search-staff.tsx
var import_components4 = require("@react-email/components");
var import_jsx_runtime4 = require("react/jsx-runtime");
var ROW_STYLE2 = {
  margin: "0 0 12px",
  fontFamily: APOLOGETIA_FONT,
  fontSize: "15px",
  lineHeight: "24px",
  color: APOLOGETIA_COLORS.text,
  wordBreak: "break-word"
};
function SearchDetailRow({ label, value, last = false }) {
  return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(import_components4.Text, { style: last ? { ...ROW_STYLE2, margin: 0 } : ROW_STYLE2, children: [
    /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("strong", { style: { color: APOLOGETIA_COLORS.navy }, children: `${label}:` }),
    " ",
    value
  ] });
}
function ApologetiaChurchSearchStaffEmail({
  email,
  phone,
  cep,
  travelModeLabel,
  nearestChurchName,
  searchedAtBrt,
  assetsBaseUrl
}) {
  return /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
    ApologetiaEmailShell,
    {
      previewText: `Nova busca de igreja no ApologetIA \u2014 CEP ${cep} (${email})`,
      heroTitle: "Nova busca de igreja",
      heroSubtitle: "Um visitante procurou uma igreja perto de casa pelo ApologetIA.",
      assetsBaseUrl,
      footer: /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(import_components4.Text, { style: { margin: 0, fontSize: "13px", lineHeight: "20px", color: APOLOGETIA_COLORS.muted }, children: "Notifica\xE7\xE3o interna autom\xE1tica enviada \xE0 equipe ApologetIA." }),
      children: /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(
        import_components4.Section,
        {
          className: "ap-section",
          style: { ...APOLOGETIA_SECTION_SIDE_PADDING, paddingTop: "24px", paddingBottom: "32px" },
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(import_components4.Section, { style: { paddingBottom: "24px" }, children: /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(
              import_components4.Section,
              {
                className: "ap-card",
                style: {
                  backgroundColor: APOLOGETIA_COLORS.cardBg,
                  borderLeft: `4px solid ${APOLOGETIA_COLORS.orange}`,
                  borderRadius: "10px",
                  padding: "20px 16px"
                },
                children: [
                  /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(import_components4.Text, { style: ROW_STYLE2, children: [
                    /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("strong", { style: { color: APOLOGETIA_COLORS.navy }, children: "E-mail:" }),
                    " ",
                    /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
                      import_components4.Link,
                      {
                        href: `mailto:${email}`,
                        style: { color: APOLOGETIA_COLORS.navy, textDecoration: "underline", wordBreak: "break-word" },
                        children: email
                      }
                    )
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(SearchDetailRow, { label: "Telefone", value: phone }),
                  /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(SearchDetailRow, { label: "CEP", value: cep }),
                  /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(SearchDetailRow, { label: "Como vai", value: travelModeLabel }),
                  /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(SearchDetailRow, { label: "Igreja mais pr\xF3xima", value: nearestChurchName }),
                  /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(SearchDetailRow, { label: "Data/Hora (BRT)", value: searchedAtBrt, last: true })
                ]
              }
            ) }),
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
              import_components4.Button,
              {
                href: `mailto:${email}`,
                style: { ...APOLOGETIA_BUTTON_BASE, backgroundColor: APOLOGETIA_COLORS.orange },
                children: "Responder para o visitante"
              }
            )
          ]
        }
      )
    }
  );
}

// src/modules/churches/strategies/church-search-lead-dispatch.strategy.ts
var TRAVEL_MODE_LABELS = {
  pedestrian: "a p\xE9",
  transport: "por transporte"
};
function formatCep(rawCep) {
  const digits = rawCep.replaceAll(/\D/g, "");
  return digits.length === 8 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : rawCep.trim();
}
function formatBrtTimestamp(isoOrDate, fallback) {
  const parsed = typeof isoOrDate === "string" ? new Date(isoOrDate) : fallback;
  const date = Number.isNaN(parsed.getTime()) ? fallback : parsed;
  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "medium",
    timeZone: "America/Sao_Paulo"
  }).format(date);
}
function isTravelMode(value) {
  return value === "pedestrian" || value === "transport";
}
function readNonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
function parseChurchSearchLead(event) {
  const raw = event.payload;
  const email = readNonEmptyString(raw.email);
  if (!email) return err(new InvalidFormPayloadError("churchSearch.email"));
  const rawCep = readNonEmptyString(raw.cep);
  if (!rawCep) return err(new InvalidFormPayloadError("churchSearch.cep"));
  if (!isTravelMode(raw.mode)) {
    return err(new InvalidFormPayloadError("churchSearch.mode"));
  }
  const rawPhone = readNonEmptyString(raw.phone);
  return ok({
    email,
    phone: rawPhone ? formatPhone(rawPhone) : "n\xE3o informado",
    cep: formatCep(rawCep),
    travelModeLabel: TRAVEL_MODE_LABELS[raw.mode],
    nearestChurchName: readNonEmptyString(raw.nearestChurchName) ?? "nenhuma encontrada",
    searchedAtBrt: formatBrtTimestamp(raw.searchedAt, event.occurredAt)
  });
}
function buildPlainTextMessage(lead) {
  return [
    "Nova busca de igreja pelo site ApologetIA:",
    "",
    `Email: ${lead.email}`,
    `Telefone: ${lead.phone}`,
    `CEP: ${lead.cep}`,
    `Como vai: ${lead.travelModeLabel}`,
    `Igreja mais pr\xF3xima: ${lead.nearestChurchName}`,
    `Data/Hora (BRT): ${lead.searchedAtBrt}`
  ].join("\n");
}
var ChurchSearchLeadDispatchStrategy = class {
  constructor(staffRecipient) {
    this.staffRecipient = staffRecipient;
  }
  staffRecipient;
  async buildDispatch(event) {
    const parsed = parseChurchSearchLead(event);
    if (!parsed.success) return parsed;
    const lead = parsed.value;
    const html = await (0, import_render3.render)(
      import_react3.default.createElement(ApologetiaChurchSearchStaffEmail, {
        ...lead,
        assetsBaseUrl: env.EMAIL_ASSETS_BASE_URL
      })
    );
    return ok({
      emails: [
        {
          to: resolveStaffRecipient(this.staffRecipient),
          recipientKey: "staff",
          replyTo: lead.email,
          subject: buildStaffSubject("busca-igreja", `CEP ${lead.cep}`, event.publicId),
          message: buildPlainTextMessage(lead),
          html,
          channel: "cloudflare-worker",
          context: { type: "church-search", recipient: "internal" }
        }
      ]
    });
  }
};

// src/common/messages/errors/password-reset.ts
var INVALID_PASSWORD_RESET_PAYLOAD_ERROR_FN = (fieldName) => ({
  code: "INVALID_PASSWORD_RESET_PAYLOAD",
  message: fieldName ? `Payload de reset de senha inv\xE1lido: campo '${fieldName}' possui valor inesperado.` : "Payload de reset de senha inv\xE1lido: um ou mais campos possuem valores inesperados."
});

// src/modules/auth/errors/invalid-password-reset-payload-error.ts
var InvalidPasswordResetPayloadError = class extends DomainError {
  constructor(fieldName) {
    super(INVALID_PASSWORD_RESET_PAYLOAD_ERROR_FN(fieldName), "BAD_REQUEST" /* BAD_REQUEST */);
  }
};

// src/common/messages/constants/email/email.ts
var EMAIL_CONSTANTS = {
  PASSWORD_RECOVERY_SUBJECT: "Recupera\xE7\xE3o de senha",
  PASSWORD_RESET_GENERIC_MESSAGE: "Se o usu\xE1rio existir, voc\xEA receber\xE1 um e-mail com instru\xE7\xF5es para redefinir a senha."
};
var EMAIL_LOGS = {
  SMTP_VERIFIED: "transportador SMTP verificado com sucesso",
  SMTP_VERIFY_FAILED: "transportador SMTP falhou na verifica\xE7\xE3o",
  SMTP_CIRCUIT_OPENED: "Circuito do SMTP aberto ap\xF3s falhas consecutivas; envios falhar\xE3o r\xE1pido e o transportador ser\xE1 recriado.",
  BREVO_CIRCUIT_OPENED: "Circuito da API Brevo aberto ap\xF3s falhas consecutivas; envios falhar\xE3o r\xE1pido at\xE9 meia-abertura."
};

// src/common/messages/constants/auth/password-reset.ts
var PASSWORD_RESET_CONSTANTS = {
  /** Janela fixa de validade do token (30 min desde a emissão, sem renovação no reenvio). */
  TOKEN_EXPIRES_IN_MINUTES: 30,
  /** Bytes de entropia do token (64 hex chars). */
  TOKEN_LENGTH_BYTES: 32,
  /**
   * Orçamento de retry do job de e-mail: 3 tentativas × backoff fixo de 30s
   * (~1 min no pior caso), sempre validando expiresAt antes de cada envio.
   */
  JOB_ATTEMPTS: 3,
  JOB_BACKOFF_DELAY_MS: 3e4
};

// src/infra/mail/templates/forgot-password/forgot-password-text.ts
function formatPasswordResetExpiryBrt(expiresAt) {
  if (!expiresAt || Number.isNaN(expiresAt.getTime())) return void 0;
  const formatted = new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo"
  }).format(expiresAt);
  return `${formatted} (hor\xE1rio de Bras\xEDlia, UTC-3)`;
}
function forgotPasswordTextTemplate(userName, token, expiresAtFormatted) {
  const url = `${env.FRONTEND_URL}/reset-password/${token}`;
  const appName = env.APP_NAME;
  const validityLine = expiresAtFormatted ? `Este link \xE9 v\xE1lido por ${PASSWORD_RESET_CONSTANTS.TOKEN_EXPIRES_IN_MINUTES} minutos (at\xE9 ${expiresAtFormatted}).` : `Este link \xE9 v\xE1lido por ${PASSWORD_RESET_CONSTANTS.TOKEN_EXPIRES_IN_MINUTES} minutos.`;
  return `
Ol\xE1, ${userName}!

Recebemos uma solicita\xE7\xE3o para redefinir a sua senha. Para continuar, acesse o link abaixo:

${url}

${validityLine}

Se voc\xEA n\xE3o solicitou a recupera\xE7\xE3o de senha, ignore este e-mail.

Atenciosamente,
Equipe ${appName}
  `.trim();
}

// src/infra/mail/templates/react/forgot-password.tsx
var import_components5 = require("@react-email/components");
var import_jsx_runtime5 = require("react/jsx-runtime");
var DEFAULT_ASSETS_BASE_URL = "https://evangelismo-digital-sage.vercel.app";
var BODY_TEXT_STYLE2 = {
  margin: "0 0 16px",
  fontFamily: APOLOGETIA_FONT,
  fontSize: "16px",
  lineHeight: "26px",
  color: APOLOGETIA_COLORS.text
};
function ForgotPasswordEmail({
  userName,
  resetUrl,
  appName,
  expiresInMinutes,
  expiresAtFormatted,
  assetsBaseUrl = DEFAULT_ASSETS_BASE_URL
}) {
  const validityCopy = expiresAtFormatted ? `Este link \xE9 v\xE1lido por ${expiresInMinutes} minutos (at\xE9 ${expiresAtFormatted}).` : `Este link \xE9 v\xE1lido por ${expiresInMinutes} minutos.`;
  return /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
    ApologetiaEmailShell,
    {
      previewText: `Redefina sua senha no ${appName}. O link expira em ${expiresInMinutes} minutos.`,
      heroTitle: "Recupera\xE7\xE3o de Senha",
      heroSubtitle: "Use o bot\xE3o abaixo para criar uma nova senha com seguran\xE7a.",
      assetsBaseUrl,
      footer: /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(import_components5.Text, { style: { margin: 0, fontSize: "13px", lineHeight: "20px", color: APOLOGETIA_COLORS.muted }, children: "Se voc\xEA n\xE3o solicitou a recupera\xE7\xE3o de senha, ignore este e-mail com seguran\xE7a." }),
      children: /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(
        import_components5.Section,
        {
          className: "ap-section",
          style: { ...APOLOGETIA_SECTION_SIDE_PADDING, paddingTop: "28px", paddingBottom: "32px" },
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
              import_components5.Text,
              {
                style: {
                  margin: "0 0 16px",
                  fontSize: "20px",
                  lineHeight: "28px",
                  fontWeight: 700,
                  color: APOLOGETIA_COLORS.navy
                },
                children: `Ol\xE1, ${userName}!`
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(import_components5.Text, { style: BODY_TEXT_STYLE2, children: "Recebemos uma solicita\xE7\xE3o para redefinir a sua senha. Para continuar, toque no bot\xE3o abaixo:" }),
            /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(import_components5.Section, { style: { paddingTop: "4px", paddingBottom: "20px" }, children: /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(import_components5.Button, { href: resetUrl, style: { ...APOLOGETIA_BUTTON_BASE, backgroundColor: APOLOGETIA_COLORS.orange }, children: "Redefinir senha" }) }),
            /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(import_components5.Section, { style: { paddingBottom: "20px" }, children: /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(
              import_components5.Section,
              {
                className: "ap-card",
                style: {
                  backgroundColor: APOLOGETIA_COLORS.cardBg,
                  borderLeft: `4px solid ${APOLOGETIA_COLORS.orange}`,
                  borderRadius: "10px",
                  padding: "16px"
                },
                children: [
                  /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(import_components5.Text, { style: { margin: "0 0 6px", fontSize: "14px", lineHeight: "20px", color: APOLOGETIA_COLORS.muted }, children: "Ou copie e cole este link no seu navegador:" }),
                  /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
                    import_components5.Link,
                    {
                      href: resetUrl,
                      style: {
                        fontSize: "14px",
                        lineHeight: "22px",
                        color: APOLOGETIA_COLORS.navy,
                        textDecoration: "underline",
                        wordBreak: "break-all"
                      },
                      children: resetUrl
                    }
                  )
                ]
              }
            ) }),
            /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(import_components5.Text, { style: BODY_TEXT_STYLE2, children: validityCopy }),
            /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(import_components5.Text, { style: { margin: 0, fontSize: "16px", lineHeight: "26px", color: APOLOGETIA_COLORS.text }, children: [
              "Atenciosamente,",
              /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("br", {}),
              /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("strong", { style: { color: APOLOGETIA_COLORS.navy }, children: `Equipe ${appName}` })
            ] })
          ]
        }
      )
    }
  );
}

// src/modules/auth/strategies/password-reset-dispatch.strategy.ts
var import_render4 = require("@react-email/render");
var import_react4 = __toESM(require("react"));
function resolveTokenExpiryDate(event, payload) {
  if (event.expiresAt) return new Date(event.expiresAt);
  if (typeof payload.tokenExpiresAt === "string") {
    const parsed = new Date(payload.tokenExpiresAt);
    return Number.isNaN(parsed.getTime()) ? void 0 : parsed;
  }
  return void 0;
}
function renderForgotPasswordHtml(name, url, expiresAtFormatted) {
  return (0, import_render4.render)(
    import_react4.default.createElement(ForgotPasswordEmail, {
      userName: name,
      resetUrl: url,
      appName: env.APP_NAME,
      expiresInMinutes: PASSWORD_RESET_CONSTANTS.TOKEN_EXPIRES_IN_MINUTES,
      expiresAtFormatted,
      assetsBaseUrl: env.EMAIL_ASSETS_BASE_URL
    })
  );
}
var PasswordResetDispatchStrategy = class {
  async buildDispatch(event) {
    const rawPayload = event.payload;
    const payloadResult = this.parsePayload(rawPayload);
    if (isErr(payloadResult)) return payloadResult;
    const { name, email, token } = payloadResult.value;
    const expiresAtFormatted = formatPasswordResetExpiryBrt(resolveTokenExpiryDate(event, rawPayload));
    const html = await renderForgotPasswordHtml(name, `${env.FRONTEND_URL}/reset-password/${token}`, expiresAtFormatted);
    return ok({
      emails: [
        {
          to: email,
          recipientKey: "user",
          channel: "brevo",
          subject: EMAIL_CONSTANTS.PASSWORD_RECOVERY_SUBJECT,
          message: forgotPasswordTextTemplate(name, token, expiresAtFormatted),
          context: { type: "password-reset", recipient: "user" },
          html
        }
      ],
      jobOptions: {
        attempts: PASSWORD_RESET_CONSTANTS.JOB_ATTEMPTS,
        backoff: { type: "fixed", delay: PASSWORD_RESET_CONSTANTS.JOB_BACKOFF_DELAY_MS }
      }
    });
  }
  parsePayload(payload) {
    const name = this.getStringField(payload.name, "payload.name");
    if (isErr(name)) return name;
    const email = this.getStringField(payload.email, "payload.email");
    if (isErr(email)) return email;
    const token = this.getStringField(payload.token, "payload.token");
    if (isErr(token)) return token;
    return ok({ name: name.value, email: email.value, token: token.value });
  }
  getStringField(value, fieldName) {
    if (typeof value === "string" && value.length > 0) {
      return ok(value);
    }
    return err(new InvalidPasswordResetPayloadError(fieldName));
  }
};

// src/common/messages/errors/outbox.ts
var OUTBOX_ERRORS = {
  EVENT_NOT_FOUND: {
    code: "OUTBOX_EVENT_NOT_FOUND",
    message: "O evento de outbox solicitado n\xE3o foi encontrado no banco de dados."
  },
  OPERATION_FAILED: {
    code: "OUTBOX_OPERATION_FAILED",
    message: "Falha ao processar opera\xE7\xE3o da outbox no banco de dados."
  }
};
var UNKNOWN_OUTBOX_EVENT_TYPE_ERROR_FN = (eventType) => ({
  code: "UNKNOWN_OUTBOX_EVENT_TYPE",
  message: `Nenhuma estrat\xE9gia de despacho registrada para o tipo de evento '${eventType}'.`
});

// src/infra/outbox/errors/unknown-outbox-event-type-error.ts
var UnknownOutboxEventTypeError = class extends InfrastructureError {
  constructor(eventType) {
    super(UNKNOWN_OUTBOX_EVENT_TYPE_ERROR_FN(eventType));
  }
};

// src/infra/outbox/jobs/outbox-dispatch-strategy-registry.ts
var OutboxDispatchStrategyRegistry = class {
  strategies;
  constructor(entries) {
    this.strategies = new Map(entries);
  }
  resolve(eventType) {
    const strategy = this.strategies.get(eventType);
    if (!strategy) {
      return err(new UnknownOutboxEventTypeError(eventType));
    }
    return ok(strategy);
  }
};

// src/infra/outbox/jobs/make-outbox-dispatch-registry.ts
function makeOutboxDispatchStrategyRegistry() {
  return new OutboxDispatchStrategyRegistry([
    [OUTBOX_EVENT_TYPES.FORM_SUBMISSION_CREATED, new FormSubmissionDispatchStrategy()],
    [OUTBOX_EVENT_TYPES.CHURCH_SEARCH_LEAD_CREATED, new ChurchSearchLeadDispatchStrategy()],
    [OUTBOX_EVENT_TYPES.PASSWORD_RESET_REQUESTED, new PasswordResetDispatchStrategy()]
  ]);
}

// src/infra/redis/connections/restore-on-reconnect.ts
function restoreOnReconnect(redis, restore) {
  redis.on("ready", () => {
    restore().catch((err2) => {
      logger.error({ err: err2 }, "Falha ao restaurar agendamentos e limites ap\xF3s a reconex\xE3o com o Redis");
    });
  });
}

// src/infra/mail/workers/mail-worker.ts
var import_bullmq7 = require("bullmq");

// src/common/messages/errors/queue.ts
var QUEUE_ERRORS = {
  JOB_ALREADY_PROCESSING: {
    code: "JOB_ALREADY_PROCESSING",
    message: "Bloqueio de Idempot\xEAncia: Job em processamento simult\xE2neo por outra thread."
  },
  SMTP_DISPATCH_FAILED: {
    code: "SMTP_DISPATCH_FAILED",
    message: "Falha cr\xEDtica ao despachar os e-mails via servidor SMTP."
  }
};

// src/infra/mail/errors/smtp-dispatch-error.ts
var SmtpDispatchError = class extends InfrastructureError {
  constructor(originalError) {
    super(QUEUE_ERRORS.SMTP_DISPATCH_FAILED, originalError);
  }
};

// src/infra/mail/services/send-email.service.ts
var SendEmailUseCase = class {
  constructor(mailSender2) {
    this.mailSender = mailSender2;
  }
  mailSender;
  async execute({
    to,
    replyTo,
    subject,
    message,
    html,
    attachments,
    channel
  }) {
    try {
      const info = await this.mailSender.send({ to, replyTo, subject, message, html, attachments, channel });
      return ok(info);
    } catch (error) {
      return err(new SmtpDispatchError(error));
    }
  }
};

// src/infra/mail/brevo-mail-sender.ts
var import_cockatiel = require("cockatiel");
var BREVO_SEND_PATH = "/v3/smtp/email";
var BrevoMailSender = class {
  constructor(config, fetchImpl = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.breaker = createBrevoBreaker(config.circuitBreaker);
    this.breaker?.onBreak(() => {
      logger.warn(EMAIL_LOGS.BREVO_CIRCUIT_OPENED);
    });
  }
  config;
  fetchImpl;
  breaker;
  async send(request) {
    if (!this.breaker) {
      return this.dispatch(request);
    }
    return this.breaker.execute(() => this.dispatch(request));
  }
  get circuitState() {
    return this.breaker?.state ?? null;
  }
  async dispatch(request) {
    const endpoint = `${trimTrailingSlash(this.config.apiBaseUrl)}${BREVO_SEND_PATH}`;
    const payload = buildBrevoPayload(this.config, request);
    const response = await this.fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "api-key": this.config.apiKey,
        "content-type": "application/json",
        accept: "application/json"
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.config.timeoutMs)
    });
    if (!response.ok) {
      throw await buildHttpDispatchError("Brevo API", response);
    }
    return buildHttpSentMessageInfo("Brevo", response, this.config.senderEmail, request.to);
  }
};
function buildBrevoPayload(config, request) {
  const replyToEmail = request.replyTo ?? config.replyToEmail;
  return {
    sender: { name: config.senderName, email: config.senderEmail },
    ...replyToEmail ? { replyTo: { email: replyToEmail } } : {},
    to: [{ email: request.to }],
    subject: sanitizeMailSubject(request.subject),
    htmlContent: request.html,
    textContent: request.message
  };
}
function trimTrailingSlash(url) {
  let end = url.length;
  while (end > 0 && url.codePointAt(end - 1) === 47) {
    end -= 1;
  }
  return url.slice(0, end);
}
function createBrevoBreaker(cfg) {
  if (!cfg.enabled) {
    return null;
  }
  return (0, import_cockatiel.circuitBreaker)(
    (0, import_cockatiel.handleWhen)((err2) => !isPermanentMailHttpError(err2)),
    {
      halfOpenAfter: cfg.halfOpenAfterMs,
      breaker: new import_cockatiel.SamplingBreaker({
        threshold: cfg.failureThreshold,
        duration: cfg.samplingWindowMs,
        minimumRps: cfg.minThroughput
      })
    }
  );
}

// src/infra/mail/cloudflare-worker-mail-sender.ts
var NOTIFY_SECRET_HEADER = "X-Notify-Secret";
var CloudflareWorkerMailSender = class {
  constructor(config, fetchImpl = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }
  config;
  fetchImpl;
  async send(request) {
    const secret = this.config.secret?.trim() ?? "";
    if (!secret) {
      throw createPermanentMailError("CLOUDFLARE_EMAIL_NOTIFY_SECRET is not configured");
    }
    const response = await this.fetchImpl(this.config.endpointUrl, {
      method: "POST",
      headers: {
        [NOTIFY_SECRET_HEADER]: secret,
        "content-type": "application/json",
        accept: "application/json"
      },
      body: JSON.stringify({
        ...request.replyTo ? { replyTo: request.replyTo } : {},
        subject: sanitizeMailSubject(request.subject),
        html: request.html,
        text: request.message
      }),
      signal: AbortSignal.timeout(this.config.timeoutMs)
    });
    if (!response.ok) {
      throw await buildHttpDispatchError("Cloudflare Email Worker", response);
    }
    return buildHttpSentMessageInfo("CloudflareWorker", response, this.config.senderEmail, request.to);
  }
};

// src/infra/mail/factories/make-send-email.service.ts
function createMailSender() {
  const brevoSender = new BrevoMailSender({
    apiKey: env.BREVO_API_KEY,
    senderEmail: env.BREVO_SENDER_EMAIL,
    senderName: env.BREVO_SENDER_NAME,
    replyToEmail: env.BREVO_REPLY_TO_EMAIL,
    apiBaseUrl: env.BREVO_API_BASE_URL,
    timeoutMs: env.BREVO_TIMEOUT_MS,
    circuitBreaker: {
      enabled: env.SMTP_CIRCUIT_BREAKER_ENABLED,
      failureThreshold: env.SMTP_CIRCUIT_BREAKER_FAILURE_THRESHOLD,
      samplingWindowMs: env.SMTP_CIRCUIT_BREAKER_SAMPLING_WINDOW_MS,
      minThroughput: env.SMTP_CIRCUIT_BREAKER_MIN_THROUGHPUT,
      halfOpenAfterMs: env.SMTP_CIRCUIT_BREAKER_HALF_OPEN_AFTER_MS
    }
  });
  const cloudflareSender = new CloudflareWorkerMailSender({
    endpointUrl: env.CLOUDFLARE_EMAIL_NOTIFY_URL,
    secret: env.CLOUDFLARE_EMAIL_NOTIFY_SECRET,
    senderEmail: env.BREVO_SENDER_EMAIL,
    timeoutMs: env.CLOUDFLARE_EMAIL_NOTIFY_TIMEOUT_MS
  });
  return {
    send(request) {
      return request.channel === "cloudflare-worker" ? cloudflareSender.send(request) : brevoSender.send(request);
    }
  };
}
var mailSender = createMailSender();
function makeSendEmailUseCase() {
  return new SendEmailUseCase(mailSender);
}

// src/infra/mail/repositories/prisma-email-suppression.repository.ts
function normalizeEmail(email) {
  return email.trim().toLowerCase();
}
var PrismaEmailSuppressionRepository = class {
  async isSuppressed(email) {
    try {
      const found = await prisma.emailSuppression.findUnique({
        where: { email: normalizeEmail(email) },
        select: { id: true }
      });
      return ok(found !== null);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
  async upsertSuppression(email, reason, sourceEventId) {
    try {
      const normalized = normalizeEmail(email);
      await prisma.emailSuppression.upsert({
        where: { email: normalized },
        create: { email: normalized, reason, sourceEventId: sourceEventId ?? null },
        update: { reason, ...sourceEventId ? { sourceEventId } : {} }
      });
      return ok(void 0);
    } catch (error) {
      return err(new DatabaseQueryError(error));
    }
  }
};

// src/infra/mail/errors/job-already-processing-error.ts
var JobAlreadyProcessingError = class extends InfrastructureError {
  constructor() {
    super(QUEUE_ERRORS.JOB_ALREADY_PROCESSING);
  }
};

// src/infra/metrics/email-metrics.ts
var import_prom_client5 = require("prom-client");
var registry5 = getRegistry();
var collectMetricsEmailsSent = registry5 ? new import_prom_client5.Counter({
  name: "emails_sent_total",
  help: "Emails successfully sent to SMTP, counted per successful send (per recipient; a degraded-path re-send re-increments)",
  registers: [registry5]
}) : null;
var collectMetricsEmailsFailed = registry5 ? new import_prom_client5.Counter({
  name: "emails_failed_total",
  help: "Email send failures, counted per recipient per attempt (not per batch)",
  labelNames: ["error_type"],
  registers: [registry5]
}) : null;
var collectMetricsEmailsSkipped = registry5 ? new import_prom_client5.Counter({
  name: "emails_skipped_total",
  help: "Email jobs not sent for a non-failure reason (idempotency dedup, contention, or expiry)",
  labelNames: ["reason"],
  registers: [registry5]
}) : null;
var collectMetricsEmailBatchDuration = registry5 ? new import_prom_client5.Histogram({
  name: "email_batch_duration_seconds",
  help: "Duration of the SMTP send batch (Promise.allSettled), recorded per attempt",
  buckets: [0.5, 1, 2, 5, 10, 30, 60],
  registers: [registry5]
}) : null;
var collectMetricsEmailsPermanentRejections = registry5 ? new import_prom_client5.Counter({
  name: "emails_permanent_rejections_total",
  help: "Permanent SMTP rejections (RFC 5xx / invalid mailbox) that bypass retries via UnrecoverableError",
  registers: [registry5]
}) : null;

// src/infra/mail/workers/mail-worker.ts
function createMailJobProcessor(outboxRepository, channelControl, suppressionRepo) {
  return async (job) => {
    const { publicId, dispatchVersion } = job.data;
    const childLogger = logger.child({ jobId: job.id, publicId });
    const redisCache = getRedisCache();
    const idempotencyKey = `${REDIS_CONSTANTS.KEYS.IDEMPOTENCY_EMAIL_PREFIX}${publicId}`;
    const ctx = {
      job,
      outboxRepository,
      childLogger,
      redisCache,
      idempotencyKey,
      channelControl,
      suppressionRepo
    };
    if (await discardIfExpired(job, outboxRepository, childLogger)) return;
    if (await alreadyHandled(job, outboxRepository, childLogger, redisCache, idempotencyKey)) return;
    const completedBatch = await sendBatch(ctx);
    if (!completedBatch) return;
    const deleteResult = await deleteEventSafely(outboxRepository, publicId, dispatchVersion);
    if (isErr(deleteResult)) throw deleteResult.error;
    childLogger.info("OutboxEvent deletado com sucesso do banco de dados");
  };
}
async function discardIfExpired(job, outboxRepository, childLogger) {
  if (!job.data.expiresAt || new Date(job.data.expiresAt).getTime() > Date.now()) {
    return false;
  }
  childLogger.warn(WORKER_LOGS.EXPIRED_JOB_SKIPPED);
  const deleteResult = await outboxRepository.delete(job.data.publicId);
  if (isErr(deleteResult)) throw deleteResult.error;
  collectMetricsEmailsSkipped?.inc({ reason: "expired" });
  return true;
}
async function alreadyHandled(job, outboxRepository, childLogger, redisCache, idempotencyKey) {
  const acquired = await redisCache.set(
    idempotencyKey,
    "processing",
    "EX",
    WORKER_CONSTANTS.IDEMPOTENCY_TTL.PROCESSING_SECONDS,
    "NX"
  );
  if (acquired) return false;
  const status = await redisCache.get(idempotencyKey);
  if (status !== "completed") {
    collectMetricsEmailsSkipped?.inc({ reason: "processing" });
    throw new JobAlreadyProcessingError();
  }
  childLogger.warn(WORKER_LOGS.BATCH_ALREADY_SENT);
  const deleteResult = await deleteEventSafely(outboxRepository, job.data.publicId, job.data.dispatchVersion);
  if (isErr(deleteResult)) throw deleteResult.error;
  collectMetricsEmailsSkipped?.inc({ reason: "already_sent" });
  return true;
}
async function sendBatch(ctx) {
  try {
    const outcome = await dispatchAndEvaluate(ctx);
    if (outcome === "deferred") {
      await ctx.redisCache.del(ctx.idempotencyKey);
      return false;
    }
    ctx.childLogger.info("Lote de e-mails processado com sucesso.");
    await ctx.redisCache.set(ctx.idempotencyKey, "completed", "EX", WORKER_CONSTANTS.IDEMPOTENCY_TTL.COMPLETED_SECONDS);
    return true;
  } catch (err2) {
    await ctx.redisCache.del(ctx.idempotencyKey);
    if (err2 instanceof InfrastructureError || isUnrecoverable(err2)) throw err2;
    throw new SmtpDispatchError(err2);
  }
}
async function dispatchAndEvaluate(ctx) {
  const { emails } = ctx.job.data;
  ctx.childLogger.info(`Processando lote de ${emails.length} e-mails...`);
  const end = collectMetricsEmailBatchDuration?.startTimer();
  const attempts = await Promise.all(emails.map((email) => sendSingleRecipient(ctx, email)));
  end?.();
  const partition = partitionBatchAttempts(attempts);
  recordPartitionMetrics(partition);
  return finalizePartition(ctx.job, ctx.outboxRepository, ctx.childLogger, partition);
}
async function isAlreadySentRecipient(email, recipientIdemKey, redisCache) {
  if (!email.recipientKey) return false;
  return await redisCache.get(recipientIdemKey) === "completed";
}
function makeSuppressedAttempt(email, recipientKey, channel) {
  collectMetricsEmailsSkipped?.inc({ reason: "suppressed" });
  return {
    email,
    recipientKey,
    channel,
    kind: "permanent",
    error: createPermanentMailError(`Suppressed recipient skipped before Brevo call: ${email.to}`)
  };
}
async function sendSingleRecipient(ctx, email) {
  const recipientKey = resolveRecipientKey(email);
  const channel = resolveMailChannel(email);
  const recipientIdemKey = `${REDIS_CONSTANTS.KEYS.IDEMPOTENCY_EMAIL_PREFIX}${ctx.job.data.publicId}:${recipientKey}`;
  if (await isAlreadySentRecipient(email, recipientIdemKey, ctx.redisCache)) {
    return { email, recipientKey, channel, kind: "skipped" };
  }
  if (channel === "brevo" && await isRecipientSuppressed(email.to, ctx.suppressionRepo)) {
    return makeSuppressedAttempt(email, recipientKey, channel);
  }
  const pausedUntil = await checkChannelPaused(channel, ctx.channelControl);
  if (pausedUntil) {
    return { email, recipientKey, channel, kind: "quota_paused", resumeAt: pausedUntil };
  }
  return executeRecipientSend(ctx, email, recipientKey, channel, recipientIdemKey);
}
async function isRecipientSuppressed(email, suppressionRepo) {
  if (!suppressionRepo) return false;
  const res = await suppressionRepo.isSuppressed(email);
  return !isErr(res) && res.value;
}
async function checkChannelPaused(channel, channelControl) {
  if (!channelControl) return null;
  const stateResult = await channelControl.getChannelState(channel);
  if (!isErr(stateResult) && stateResult.value.paused && stateResult.value.pausedUntil) {
    return stateResult.value.pausedUntil;
  }
  return null;
}
async function executeRecipientSend(ctx, email, recipientKey, channel, recipientIdemKey) {
  try {
    const result = await makeSendEmailUseCase().execute(email);
    if (!isErr(result)) {
      if (email.recipientKey) {
        await ctx.redisCache.set(
          recipientIdemKey,
          "completed",
          "EX",
          WORKER_CONSTANTS.IDEMPOTENCY_TTL.COMPLETED_SECONDS
        );
      }
      await ctx.channelControl?.recordSuccess(channel);
      return { email, recipientKey, channel, kind: "sent" };
    }
    return await handleRecipientFailure(email, result.error, ctx.channelControl);
  } catch (error_) {
    return handleRecipientFailure(email, error_, ctx.channelControl);
  }
}
async function handleRecipientFailure(email, error, channelControl) {
  const attempt = classifySendFailure(email, error, isPermanentSmtpError);
  if (attempt.kind === "quota_paused" && attempt.resumeAt) {
    await channelControl?.pauseChannel(attempt.channel, attempt.resumeAt, OUTBOX_ERROR_CODES.BREVO_QUOTA_EXCEEDED);
  }
  return attempt;
}
function recordFailedAttemptMetrics(failures) {
  for (const failure of failures) {
    collectMetricsEmailsFailed?.inc({
      error_type: failure.error instanceof InfrastructureError ? "infra" : "smtp"
    });
  }
}
function recordPartitionMetrics(partition) {
  const sentCount = partition.succeeded.filter((item) => item.kind === "sent").length;
  if (sentCount > 0) collectMetricsEmailsSent?.inc(sentCount);
  recordFailedAttemptMetrics([...partition.permanent, ...partition.transient, ...partition.quotaPaused]);
  if (partition.permanent.length > 0) collectMetricsEmailsPermanentRejections?.inc(partition.permanent.length);
}
async function finalizePartition(job, outboxRepository, childLogger, partition) {
  const failedCount = partition.permanent.length + partition.transient.length + partition.quotaPaused.length;
  if (failedCount === 0) return "completed";
  if (partition.transient.length === 0 && partition.quotaPaused.length > 0) {
    await deferQuotaPausedBatch(job, outboxRepository, partition);
    return "deferred";
  }
  if (partition.transient.length === 0 && partition.permanent.length > 0) {
    await failPermanentBatch(job, outboxRepository, partition);
  }
  await persistSelectiveRetry(job, outboxRepository, childLogger, partition);
  throw partition.transient[0].error;
}
async function deferQuotaPausedBatch(job, outboxRepository, partition) {
  const pendingKeys = partition.quotaPaused.map((item) => item.recipientKey);
  const permanentKeys = partition.permanent.map((item) => item.recipientKey);
  const revertRes = await revertToPendingSafely(
    outboxRepository,
    {
      publicId: job.data.publicId,
      dispatchVersion: job.data.dispatchVersion,
      nextAttemptAt: partition.earliestResumeAt,
      lastErrorCode: OUTBOX_ERROR_CODES.BREVO_QUOTA_EXCEEDED,
      decrementAttempt: true,
      pendingRecipients: pendingKeys,
      ...permanentKeys.length > 0 ? { permanentRecipientKeys: permanentKeys } : {}
    },
    "PENDING" /* PENDING */
  );
  if (isErr(revertRes)) throw revertRes.error;
}
async function failPermanentBatch(job, outboxRepository, partition) {
  const permanentKeys = partition.permanent.map((item) => item.recipientKey);
  await markTerminalFailedSafely(
    outboxRepository,
    {
      publicId: job.data.publicId,
      dispatchVersion: job.data.dispatchVersion,
      fromStatus: "SENDING" /* SENDING */,
      lastErrorCode: OUTBOX_ERROR_CODES.PROVIDER_PERMANENT,
      permanentRecipientKeys: permanentKeys,
      pendingRecipients: []
    },
    "FAILED" /* FAILED */
  );
  const firstError = partition.permanent[0].error;
  const message = firstError instanceof Error ? firstError.message : String(firstError);
  throw new import_bullmq7.UnrecoverableError(message);
}
async function saveRecipientProgress(outboxRepository, job, pendingKeys, permanentKeys) {
  const { publicId, dispatchVersion } = job.data;
  if (dispatchVersion !== void 0 && outboxRepository.updateRecipientProgress) {
    const res2 = await outboxRepository.updateRecipientProgress({
      publicId,
      expectedVersion: dispatchVersion,
      pendingRecipients: pendingKeys,
      ...permanentKeys.length > 0 ? { permanentRecipientKeys: permanentKeys } : {}
    });
    return !isErr(res2);
  }
  const res = await outboxRepository.updatePendingRecipients(publicId, pendingKeys);
  return !isErr(res);
}
async function persistSelectiveRetry(job, outboxRepository, childLogger, partition) {
  if (partition.succeeded.length === 0 && partition.permanent.length === 0) return;
  const remaining = [...partition.transient, ...partition.quotaPaused];
  const pendingKeys = remaining.map((item) => item.recipientKey);
  const permanentKeys = partition.permanent.map((item) => item.recipientKey);
  childLogger.warn(
    { successCount: partition.succeeded.length, failureCount: remaining.length + partition.permanent.length },
    WORKER_LOGS.PARTIAL_BATCH_FAILURE
  );
  const saved = await saveRecipientProgress(outboxRepository, job, pendingKeys, permanentKeys);
  if (!saved) {
    childLogger.error({ publicId: job.data.publicId }, WORKER_LOGS.PENDING_RECIPIENTS_UPDATE_FAILED);
    return;
  }
  try {
    await job.updateData({ ...job.data, emails: remaining.map((item) => item.email) });
  } catch {
    childLogger.error({ publicId: job.data.publicId }, WORKER_LOGS.JOB_DATA_UPDATE_FAILED);
  }
}
var SMTP_PERMANENT_CODE_MIN = 500;
var SMTP_PERMANENT_CODE_MAX = 600;
function has5xxResponseCode(code) {
  return typeof code === "number" && code >= SMTP_PERMANENT_CODE_MIN && code < SMTP_PERMANENT_CODE_MAX;
}
function has5xxResponseText(response) {
  return typeof response === "string" && /^5\d\d/.test(response.trim());
}
function matchesPermanentCriteria(target) {
  return has5xxResponseCode(target.responseCode) || target.code === "EENVELOPE" || has5xxResponseText(target.response);
}
function isObject(val) {
  return typeof val === "object" && val !== null;
}
function extractCandidates(error) {
  if (!isObject(error)) return [];
  const err2 = error;
  const candidates = [err2];
  if (isObject(err2.cause)) candidates.push(err2.cause);
  if (isObject(err2.originalError)) candidates.push(err2.originalError);
  return candidates;
}
function isPermanentSmtpError(error) {
  return extractCandidates(error).some(matchesPermanentCriteria);
}
function createJobFailureHandler(outboxRepository) {
  return async (job, err2) => {
    await handleJobFailure(job, err2, outboxRepository);
  };
}
function jobContext(job) {
  return {
    jobId: job?.id,
    publicId: job?.data.publicId,
    dispatchVersion: job?.data.dispatchVersion,
    attemptNumber: job?.data.attemptNumber
  };
}
async function handleJobFailure(job, err2, outboxRepository) {
  const context = jobContext(job);
  try {
    if (isTransientBullMQGlitch(err2)) {
      logger.warn({ jobId: context.jobId }, WORKER_LOGS.BULLMQ_NETWORK_GLITCH);
      return;
    }
    logFailure(job, err2);
    if (!isFinalFailure(job, err2)) return;
    captureError(err2, { jobId: context.jobId, publicId: context.publicId });
    if (isUnrecoverable(err2)) {
      await markPermanentFromFailureHandler(context, outboxRepository);
      return;
    }
    await scheduleNextCycleOrFail(context, outboxRepository);
  } catch (handlerError) {
    logger.error({ jobId: context.jobId, err: handlerError }, WORKER_LOGS.FAILURE_HANDLER_ERROR);
    captureError(handlerError, { jobId: context.jobId });
  }
}
async function markPermanentFromFailureHandler(context, outboxRepository) {
  if (!context.publicId) return;
  await markTerminalFailedSafely(
    outboxRepository,
    {
      publicId: context.publicId,
      dispatchVersion: context.dispatchVersion,
      fromStatus: "SENDING" /* SENDING */,
      lastErrorCode: OUTBOX_ERROR_CODES.PROVIDER_PERMANENT
    },
    "FAILED" /* FAILED */
  );
}
async function markExhaustedTerminal(publicId, dispatchVersion, outboxRepository) {
  await markTerminalFailedSafely(
    outboxRepository,
    {
      publicId,
      dispatchVersion,
      fromStatus: "SENDING" /* SENDING */,
      lastErrorCode: OUTBOX_ERROR_CODES.TRANSIENT_EXHAUSTED
    },
    "FAILED" /* FAILED */
  );
}
async function scheduleNextCycleOrFail(context, outboxRepository) {
  const { jobId, publicId, dispatchVersion, attemptNumber } = context;
  if (!publicId) return;
  if (attemptNumber !== void 0 && attemptNumber >= OUTBOX_CONSTANTS.THRESHOLDS.MAX_DISPATCH_ATTEMPTS) {
    await markExhaustedTerminal(publicId, dispatchVersion, outboxRepository);
    return;
  }
  const nextAttemptAt = attemptNumber !== void 0 ? computeOutboxNextAttemptAt(attemptNumber) : null;
  const revertResult = await revertToPendingSafely(
    outboxRepository,
    { publicId, dispatchVersion, nextAttemptAt, lastErrorCode: OUTBOX_ERROR_CODES.TRANSIENT_RETRY },
    "PENDING" /* PENDING */
  );
  if (isErr(revertResult)) {
    logger.warn({ jobId, publicId, error: revertResult.error }, WORKER_LOGS.OUTBOX_REVERT_AFTER_FINAL_FAILURE_ERROR);
    captureError(revertResult.error, { jobId, publicId });
    return;
  }
  logger.warn({ jobId, publicId }, WORKER_LOGS.OUTBOX_REVERTED_AFTER_FINAL_FAILURE);
}
function isFinalFailure(job, err2) {
  if (job == null) return false;
  return isUnrecoverable(err2) || isStalledFinal(err2) || job.attemptsMade >= (job.opts.attempts ?? 1);
}
function isUnrecoverable(err2) {
  if (err2 instanceof import_bullmq7.UnrecoverableError) return true;
  if (typeof err2 !== "object" || err2 === null) return false;
  return "name" in err2 && err2.name === "UnrecoverableError";
}
function isStalledFinal(err2) {
  return err2.message.includes("job stalled more than allowable limit");
}
function isTransientBullMQGlitch(err2) {
  const message = err2.message;
  return !isStalledFinal(err2) && (message.includes("Missing lock") || message.includes("job stalled"));
}
function logFailure(job, err2) {
  const isInfrastructureError = "body" in err2 && "statusCode" in err2;
  if (!isInfrastructureError) {
    logger.error({ jobId: job?.id, err: err2.message }, WORKER_LOGS.GENERIC_WORKER_FAILURE);
    return;
  }
  const infraError = err2;
  logger.error(
    { jobId: job?.id, code: infraError.body.code, cause: infraError.cause },
    `Falha de Infraestrutura: ${infraError.message}`
  );
}
function startMailWorker(outboxRepository, channelControl = new PrismaMailChannelControlRepository(), suppressionRepo = new PrismaEmailSuppressionRepository()) {
  const workerConnection = createWorkerConnection();
  attachRedisLogger(workerConnection, "MailWorker");
  const worker2 = new import_bullmq7.Worker(
    QUEUE.NAMES.MAIL,
    createMailJobProcessor(outboxRepository, channelControl, suppressionRepo),
    {
      connection: workerConnection,
      concurrency: WORKER_CONSTANTS.MAIL.CONCURRENCY_LIMIT,
      lockDuration: WORKER_CONSTANTS.MAIL.LOCK_DURATION_MS,
      stalledInterval: WORKER_CONSTANTS.MAIL.STALLED_INTERVAL_MS,
      limiter: {
        max: env.MAIL_RATE_LIMIT_MAX,
        duration: env.MAIL_RATE_LIMIT_DURATION_MS
      }
    }
  );
  logWorkerErrors(worker2, "MailWorker");
  const onJobFailed = createJobFailureHandler(outboxRepository);
  worker2.on("failed", (job, err2) => {
    void onJobFailed(job, err2);
  });
  return worker2;
}

// src/infra/outbox/workers/outbox-dispatch-worker.ts
var import_bullmq8 = require("bullmq");
function createOutboxDispatchJobProcessor(processor) {
  return async (job) => {
    try {
      if (typeof processor.processByPublicId === "function") {
        await processor.processByPublicId(job.data.publicId);
      } else {
        await processor.processSingleEvent(job.data.event);
      }
    } catch (error) {
      logger.error({ jobId: job.id, publicId: job.data.publicId, error }, "Falha no processamento do evento de outbox");
      captureError(error, { jobId: job.id, publicId: job.data.publicId });
      throw error;
    }
  };
}
function startOutboxDispatchWorker(processor) {
  const workerConnection = createWorkerConnection();
  attachRedisLogger(workerConnection, "OutboxDispatchWorker");
  const worker2 = new import_bullmq8.Worker(
    QUEUE.NAMES.OUTBOX_DISPATCH,
    createOutboxDispatchJobProcessor(processor),
    {
      connection: workerConnection,
      concurrency: WORKER_CONSTANTS.OUTBOX_DISPATCH.CONCURRENCY_LIMIT,
      lockDuration: WORKER_CONSTANTS.OUTBOX_DISPATCH.LOCK_DURATION_MS,
      stalledInterval: WORKER_CONSTANTS.OUTBOX_DISPATCH.STALLED_INTERVAL_MS
    }
  );
  logWorkerErrors(worker2, "OutboxDispatchWorker");
  return worker2;
}

// src/infra/outbox/repositories/prisma-outbox-event.repository.ts
var import_client3 = require("@prisma/client");
function buildNotExpiredAndDueClauses(now, includeDue) {
  const clauses = [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }];
  if (includeDue) {
    clauses.push({ OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] });
  }
  return clauses;
}
function buildOptionalClaimFilters(filter) {
  const extra = {};
  if (filter.expectedVersion !== void 0) extra.dispatchVersion = filter.expectedVersion;
  if (filter.stuckBefore) extra.sendingAt = { lte: filter.stuckBefore };
  if (filter.maxAttempts !== void 0) extra.attempts = { lt: filter.maxAttempts };
  return extra;
}
function buildClaimWhere(filter) {
  const includeDue = filter.fromStatus === "PENDING" /* PENDING */ && !filter.allowFutureAttempt;
  const andClauses = filter.now ? buildNotExpiredAndDueClauses(filter.now, includeDue) : [];
  return {
    publicId: filter.publicId,
    status: filter.fromStatus,
    ...buildOptionalClaimFilters(filter),
    ...andClauses.length > 0 ? { AND: andClauses } : {}
  };
}
function buildTerminalFailWhere(params) {
  const where = { publicId: params.publicId };
  if (params.expectedVersion !== void 0) where.dispatchVersion = params.expectedVersion;
  if (params.fromStatus !== void 0) where.status = params.fromStatus;
  return where;
}
function buildTerminalFailData(params) {
  const data = {
    status: "FAILED" /* FAILED */,
    sendingAt: null,
    nextAttemptAt: null,
    failedAt: params.failedAt ?? /* @__PURE__ */ new Date(),
    lastErrorCode: params.lastErrorCode
  };
  if (params.pendingRecipients !== void 0) data.pendingRecipients = params.pendingRecipients;
  if (params.permanentRecipientKeys !== void 0) data.permanentRecipientKeys = params.permanentRecipientKeys;
  return data;
}
function resolveOldestDueDate(row) {
  if (!row) return null;
  return new Date(Math.max(row.occurredAt.getTime(), row.nextAttemptAt?.getTime() ?? 0));
}
function mapOptionalDates(raw) {
  return {
    sendingAt: raw.sendingAt ?? void 0,
    nextAttemptAt: raw.nextAttemptAt ?? void 0,
    failedAt: raw.failedAt ?? void 0,
    expiresAt: raw.expiresAt ?? void 0
  };
}
function mapOptionalOutboxFields(raw) {
  return {
    ...mapOptionalDates(raw),
    dispatchVersion: raw.dispatchVersion ?? 0,
    lastErrorCode: raw.lastErrorCode ?? void 0,
    permanentRecipientKeys: raw.permanentRecipientKeys ?? []
  };
}
var PrismaOutboxRepository = class {
  constructor(dbContext, domainErrorMapper, infraErrorMapper) {
    this.dbContext = dbContext;
    this.domainErrorMapper = domainErrorMapper;
    this.infraErrorMapper = infraErrorMapper;
  }
  dbContext;
  domainErrorMapper;
  infraErrorMapper;
  async create(data) {
    try {
      const outboxEvent = await this.dbContext.client.outboxEvent.create({
        data: {
          type: data.type,
          status: data.status,
          payload: data.payload,
          expiresAt: data.expiresAt ?? null
        }
      });
      return ok(this.toEntity(outboxEvent));
    } catch (error) {
      return err(this.domainErrorMapper.map(error));
    }
  }
  async findPending(limit) {
    try {
      const events = await this.dbContext.client.outboxEvent.findMany({
        where: { status: "PENDING" /* PENDING */ },
        orderBy: { occurredAt: "asc" },
        take: limit
      });
      return ok(events.map((e) => this.toEntity(e)));
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async findPendingDue(query) {
    try {
      const events = await this.dbContext.client.outboxEvent.findMany({
        where: {
          status: "PENDING" /* PENDING */,
          ...query.afterId !== void 0 ? { id: { gt: query.afterId } } : {},
          ...query.occurredBefore ? { occurredAt: { lte: query.occurredBefore } } : {},
          ...query.onlyExpiring ? { expiresAt: { not: null } } : {},
          AND: buildNotExpiredAndDueClauses(query.now, true)
        },
        orderBy: [{ id: "asc" }],
        take: query.limit
      });
      return ok(events.map((e) => this.toEntity(e)));
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async findStuck(stuckBefore, limit) {
    try {
      const events = await this.dbContext.client.outboxEvent.findMany({
        where: { status: "SENDING" /* SENDING */, sendingAt: { lte: stuckBefore } },
        orderBy: { sendingAt: "asc" },
        take: limit
      });
      return ok(events.map((e) => this.toEntity(e)));
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async findStuckCursor(query) {
    try {
      const events = await this.dbContext.client.outboxEvent.findMany({
        where: {
          status: "SENDING" /* SENDING */,
          sendingAt: { lte: query.stuckBefore },
          ...query.afterId !== void 0 ? { id: { gt: query.afterId } } : {},
          ...query.onlyExpiring ? { expiresAt: { not: null } } : {}
        },
        orderBy: [{ id: "asc" }],
        take: query.limit
      });
      return ok(events.map((e) => this.toEntity(e)));
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async findFailed(limit) {
    try {
      const events = await this.dbContext.client.outboxEvent.findMany({
        where: { status: "FAILED" /* FAILED */ },
        orderBy: { occurredAt: "desc" },
        take: limit
      });
      return ok(events.map((e) => this.toEntity(e)));
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async retryFailed(publicId) {
    try {
      const result = await this.dbContext.client.outboxEvent.updateMany({
        where: { publicId, status: "FAILED" /* FAILED */ },
        data: {
          status: "PENDING" /* PENDING */,
          sendingAt: null,
          nextAttemptAt: null,
          failedAt: null,
          lastErrorCode: null,
          attempts: 0,
          dispatchVersion: { increment: 1 }
        }
      });
      return ok(result.count === 1);
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async findByPublicId(publicId) {
    try {
      const event = await this.dbContext.client.outboxEvent.findUnique({ where: { publicId } });
      return ok(event ? this.toEntity(event) : null);
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async claim(filter) {
    try {
      const result = await this.dbContext.client.outboxEvent.updateMany({
        where: buildClaimWhere(filter),
        data: {
          status: "SENDING" /* SENDING */,
          sendingAt: filter.now ?? /* @__PURE__ */ new Date(),
          nextAttemptAt: null,
          attempts: { increment: 1 },
          dispatchVersion: { increment: 1 }
        }
      });
      return ok(result.count === 1);
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async revertSendingToPending(params) {
    try {
      const result = await this.dbContext.client.outboxEvent.updateMany({
        where: {
          publicId: params.publicId,
          status: "SENDING" /* SENDING */,
          dispatchVersion: params.expectedVersion
        },
        data: {
          status: "PENDING" /* PENDING */,
          sendingAt: null,
          nextAttemptAt: params.nextAttemptAt,
          ...params.lastErrorCode !== void 0 ? { lastErrorCode: params.lastErrorCode } : {},
          ...params.decrementAttempt ? { attempts: { decrement: 1 } } : {},
          ...params.pendingRecipients !== void 0 ? { pendingRecipients: params.pendingRecipients } : {},
          ...params.permanentRecipientKeys !== void 0 ? { permanentRecipientKeys: params.permanentRecipientKeys } : {}
        }
      });
      return ok(result.count === 1);
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async markTerminalFailed(params) {
    try {
      const result = await this.dbContext.client.outboxEvent.updateMany({
        where: buildTerminalFailWhere(params),
        data: buildTerminalFailData(params)
      });
      return ok(result.count === 1);
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async deleteByVersion(publicId, expectedVersion) {
    try {
      const result = await this.dbContext.client.outboxEvent.deleteMany({
        where: { publicId, status: "SENDING" /* SENDING */, dispatchVersion: expectedVersion }
      });
      return ok(result.count === 1);
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async updateRecipientProgress(params) {
    try {
      const result = await this.dbContext.client.outboxEvent.updateMany({
        where: {
          publicId: params.publicId,
          status: "SENDING" /* SENDING */,
          dispatchVersion: params.expectedVersion
        },
        data: {
          pendingRecipients: params.pendingRecipients,
          ...params.permanentRecipientKeys !== void 0 ? { permanentRecipientKeys: params.permanentRecipientKeys } : {}
        }
      });
      return ok(result.count === 1);
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async updateStatus(publicId, status) {
    try {
      await this.dbContext.client.outboxEvent.update({
        where: { publicId },
        data: {
          status,
          ...status === "SENDING" /* SENDING */ ? { sendingAt: /* @__PURE__ */ new Date(), attempts: { increment: 1 } } : { sendingAt: null, ...status === "FAILED" /* FAILED */ ? { failedAt: /* @__PURE__ */ new Date() } : {} }
        }
      });
      return ok(void 0);
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async updatePendingRecipients(publicId, pendingRecipients) {
    try {
      await this.dbContext.client.outboxEvent.update({
        where: { publicId },
        data: { pendingRecipients }
      });
      return ok(void 0);
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async delete(publicId) {
    try {
      await this.dbContext.client.outboxEvent.delete({ where: { publicId } });
      return ok(void 0);
    } catch (error) {
      if (error instanceof import_client3.Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
        return ok(void 0);
      }
      return err(this.infraErrorMapper.map(error));
    }
  }
  async deleteExpired(now, batchSize) {
    try {
      const batch = await this.dbContext.client.outboxEvent.findMany({
        where: { expiresAt: { lte: now } },
        select: { id: true },
        orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
        take: batchSize
      });
      if (batch.length === 0) return ok(0);
      const result = await this.dbContext.client.outboxEvent.deleteMany({
        where: { id: { in: batch.map((e) => e.id) }, expiresAt: { lte: now } }
      });
      return ok(result.count);
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async deleteOlderThan(cutoff, batchSize) {
    try {
      const batch = await this.dbContext.client.outboxEvent.findMany({
        where: { occurredAt: { lt: cutoff } },
        select: { id: true, status: true },
        orderBy: { occurredAt: "asc" },
        take: batchSize
      });
      if (batch.length === 0) return ok({ deleted: 0, byStatus: {} });
      const result = await this.dbContext.client.outboxEvent.deleteMany({
        where: { id: { in: batch.map((e) => e.id) } }
      });
      const byStatus = {};
      for (const event of batch) {
        const status = event.status;
        byStatus[status] = (byStatus[status] ?? 0) + 1;
      }
      return ok({ deleted: result.count, byStatus });
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async deleteFailedOlderThan(cutoff, batchSize) {
    try {
      const batch = await this.dbContext.client.outboxEvent.findMany({
        where: { status: "FAILED" /* FAILED */, failedAt: { lte: cutoff } },
        select: { id: true },
        orderBy: [{ failedAt: "asc" }, { id: "asc" }],
        take: batchSize
      });
      if (batch.length === 0) return ok(0);
      const result = await this.dbContext.client.outboxEvent.deleteMany({
        where: { id: { in: batch.map((e) => e.id) }, status: "FAILED" /* FAILED */, failedAt: { lte: cutoff } }
      });
      return ok(result.count);
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async countValidOlderThan(cutoff) {
    try {
      const [pending, sending] = await Promise.all([
        this.dbContext.client.outboxEvent.count({
          where: { status: "PENDING" /* PENDING */, occurredAt: { lt: cutoff } }
        }),
        this.dbContext.client.outboxEvent.count({
          where: { status: "SENDING" /* SENDING */, occurredAt: { lt: cutoff } }
        })
      ]);
      return ok({ pending, sending });
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  async getBacklogMetrics(now, stuckThresholdMs) {
    try {
      const [oldestPending, oldestDue, stuckSendingCount] = await this.fetchBacklogSnapshots(now, stuckThresholdMs);
      return ok({
        oldestPendingOccurredAt: oldestPending?.occurredAt ?? null,
        oldestDueAt: resolveOldestDueDate(oldestDue),
        stuckSendingCount
      });
    } catch (error) {
      return err(this.infraErrorMapper.map(error));
    }
  }
  fetchBacklogSnapshots(now, stuckThresholdMs) {
    const stuckBefore = new Date(now.getTime() - stuckThresholdMs);
    const notExpired = buildNotExpiredAndDueClauses(now, false);
    return Promise.all([
      this.dbContext.client.outboxEvent.findFirst({
        where: { status: "PENDING" /* PENDING */, AND: notExpired },
        orderBy: { occurredAt: "asc" },
        select: { occurredAt: true }
      }),
      this.dbContext.client.outboxEvent.findFirst({
        where: { status: "PENDING" /* PENDING */, AND: buildNotExpiredAndDueClauses(now, true) },
        orderBy: [{ nextAttemptAt: "asc" }, { occurredAt: "asc" }],
        select: { occurredAt: true, nextAttemptAt: true }
      }),
      this.dbContext.client.outboxEvent.count({
        where: { status: "SENDING" /* SENDING */, sendingAt: { lte: stuckBefore }, AND: notExpired }
      })
    ]);
  }
  toEntity(raw) {
    return {
      id: raw.id,
      publicId: raw.publicId,
      type: raw.type,
      status: raw.status,
      payload: raw.payload,
      attempts: raw.attempts,
      occurredAt: raw.occurredAt,
      pendingRecipients: raw.pendingRecipients,
      ...mapOptionalOutboxFields(raw)
    };
  }
};

// src/infra/outbox/errors/outbox-errors.ts
var OutboxEventNotFoundDomainError = class extends DomainError {
  constructor() {
    super(OUTBOX_ERRORS.EVENT_NOT_FOUND, "NOT_FOUND" /* NOT_FOUND */);
  }
};
var OutboxOperationFailedSystemError = class extends SystemError {
  constructor() {
    super(OUTBOX_ERRORS.OPERATION_FAILED, "INTERNAL_SERVER_ERROR" /* INTERNAL_SERVER_ERROR */);
  }
};
var OutboxEventNotFoundInfraError = class extends InfrastructureError {
  constructor(originalError) {
    super(OUTBOX_ERRORS.EVENT_NOT_FOUND, originalError);
  }
};
var OutboxOperationFailedInfraError = class extends InfrastructureError {
  constructor(originalError) {
    super(OUTBOX_ERRORS.OPERATION_FAILED, originalError);
  }
};

// src/infra/outbox/repositories/errors/outbox-prisma-error-mapping.ts
var outboxDomainPrismaErrorMapping = {
  P2025: () => new OutboxEventNotFoundDomainError(),
  P2003: () => new OutboxOperationFailedSystemError()
};
var outboxInfraPrismaErrorMapping = {
  P2025: (error) => new OutboxEventNotFoundInfraError(error),
  P2003: (error) => new OutboxOperationFailedInfraError(error)
};

// src/infra/shutdown/crash-shutdown.ts
var import_node3 = require("@sentry/node");
var SENTRY_FLUSH_TIMEOUT_MS = 2e3;
async function crashShutdown(error) {
  logger.fatal({ err: error }, "Travamento n\xE3o tratado detectado, iniciando sequ\xEAncia de encerramento por falha...");
  await reportToSentry(error);
}
async function reportToSentry(error) {
  try {
    (0, import_node3.captureException)(error instanceof Error ? error : new Error(String(error)));
    await (0, import_node3.flush)(SENTRY_FLUSH_TIMEOUT_MS);
    logger.info("Logs do Sentry enviados com sucesso.");
  } catch (sentryError) {
    logger.error({ err: sentryError }, "Erro ao enviar os logs do Sentry durante o encerramento por travamento");
  }
}

// src/worker.ts
var import_close_with_grace = __toESM(require("close-with-grace"));

// src/infra/metrics/bullmq-metrics.ts
var import_prom_client6 = require("prom-client");
var registry6 = getRegistry();
var collectMetricsBullmqJobs = registry6 ? new import_prom_client6.Gauge({
  name: "bullmq_jobs",
  help: "Current job count by state",
  labelNames: ["queue", "state"],
  registers: [registry6]
}) : null;
var queues = /* @__PURE__ */ new Map();
function registerQueue(name, queue) {
  queues.set(name, queue);
}
function unregisterQueue(name) {
  queues.delete(name);
}
async function collectBullMQMetrics() {
  if (!collectMetricsBullmqJobs) return;
  for (const [name, queue] of queues) {
    const counts = await queue.getJobCounts();
    for (const [state, count] of Object.entries(counts)) {
      collectMetricsBullmqJobs.set({ queue: name, state }, count);
    }
  }
}

// src/metrics-server.ts
var import_fastify = __toESM(require("fastify"));
var import_prom_client7 = require("prom-client");

// src/common/utils/abort-race.ts
var import_node_events = require("events");
var toError = (reason) => {
  if (reason instanceof Error) return reason;
  return new Error(String(reason));
};
var resolveAbort = (onAbort, resolve, reject) => {
  try {
    Promise.resolve(onAbort()).then(resolve, reject);
  } catch (reason) {
    reject(reason);
  }
};
var resolveIfAlreadyAborted = (signal, onAbort) => {
  if (!signal.aborted) return void 0;
  try {
    return Promise.resolve(onAbort());
  } catch (reason) {
    return Promise.reject(toError(reason));
  }
};
function abortRace(promise, signal, onAbort) {
  const aborted = resolveIfAlreadyAborted(signal, onAbort);
  if (aborted) {
    promise.catch(() => void 0);
    return aborted;
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const onResolve = (val) => {
      if (settled) return;
      settled = true;
      disposable[Symbol.dispose]();
      resolve(val);
    };
    const onReject = (err2) => {
      if (settled) return;
      settled = true;
      disposable[Symbol.dispose]();
      reject(toError(err2));
    };
    const disposable = (0, import_node_events.addAbortListener)(signal, () => {
      if (settled) return;
      settled = true;
      resolveAbort(onAbort, resolve, (reason) => {
        reject(toError(reason));
      });
    });
    promise.then(onResolve, onReject);
  });
}

// src/common/constants/http-status.ts
var HTTP_STATUS = {
  OK: 200,
  CREATED: 201,
  ACCEPTED: 202,
  NO_CONTENT: 204,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  UNPROCESSABLE_ENTITY: 422,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_SERVER_ERROR: 500,
  SERVICE_UNAVAILABLE: 503
};

// src/metrics-server.ts
var METRICS_COLLECTION_TIMEOUT_MS = 2e3;
var metricsServer = null;
var registry7 = getRegistry();
var metricsCollectionErrors = registry7 ? new import_prom_client7.Counter({
  name: "metrics_collection_errors_total",
  help: "Errors during metrics collection",
  labelNames: ["source"],
  registers: [registry7]
}) : null;
function withTimeout(promise, ms5, source) {
  return abortRace(promise, AbortSignal.timeout(ms5), () => {
    metricsCollectionErrors?.inc({ source });
    throw new Error(`${source} timeout`);
  });
}
async function startMetricsServer(options) {
  if (!env.METRICS_ENABLED) {
    logger.info("Servidor de m\xE9tricas desabilitado");
    return;
  }
  metricsServer = (0, import_fastify.default)({ logger: false });
  metricsServer.get("/metrics", async (_request, reply) => {
    const currentRegistry = getRegistry();
    if (!currentRegistry) {
      return reply.code(HTTP_STATUS.SERVICE_UNAVAILABLE).send("Metrics disabled");
    }
    try {
      await withTimeout(collectBullMQMetrics(), METRICS_COLLECTION_TIMEOUT_MS, "bullmq");
    } catch (err2) {
      logger.warn({ err: err2 }, "Falha na coleta de m\xE9tricas do BullMQ");
    }
    const results = await Promise.allSettled([
      withTimeout(currentRegistry.metrics(), METRICS_COLLECTION_TIMEOUT_MS, "prom-client")
    ]);
    const output = results.filter((r) => r.status === "fulfilled").map((r) => r.value).join("\n\n");
    reply.header("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    return output;
  });
  metricsServer.get("/health", () => ({ status: "ok" }));
  await metricsServer.listen({ host: "0.0.0.0", port: options.port });
  logger.info({ port: options.port }, "Servidor de m\xE9tricas iniciado");
}
async function stopMetricsServer() {
  const server = metricsServer;
  if (!server) return;
  metricsServer = null;
  await server.close();
  logger.info("Servidor de m\xE9tricas parado");
}

// src/infra/http/axios.ts
var import_axios = __toESM(require("axios"));

// src/infra/http/https-agent.ts
var import_node_https = __toESM(require("https"));

// src/common/utils/stable-order.ts
function byCodeUnit(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// src/infra/http/https-agent.ts
var agents = /* @__PURE__ */ new Map();
var DEFAULT_CONFIG = {
  keepAlive: true,
  keepAliveMsecs: 1e3,
  maxSockets: 128,
  maxFreeSockets: 32,
  timeout: 3e4,
  scheduling: "lifo"
};
var getHttpsAgent = (options = {}) => {
  const finalConfig = { ...DEFAULT_CONFIG, ...options };
  const key = JSON.stringify(finalConfig, Object.keys(finalConfig).sort(byCodeUnit));
  if (!agents.has(key)) {
    agents.set(key, new import_node_https.default.Agent(finalConfig));
  }
  return agents.get(key);
};
var sharedHttpsAgent = getHttpsAgent();

// src/infra/http/axios.ts
var AXIOS_DEFAULT_TIMEOUT_MS = 6e4;
var createHttpClient = (config = {}) => {
  const { agentOptions, ...axiosConfig } = config;
  const httpsAgent = agentOptions ? getHttpsAgent(agentOptions) : sharedHttpsAgent;
  return import_axios.default.create({
    httpsAgent,
    // Default request timeout (distinct from socket timeout)
    timeout: config.timeout ?? AXIOS_DEFAULT_TIMEOUT_MS,
    ...axiosConfig
  });
};

// src/infra/rate-limiter/redis-rate-limiter.ts
var import_rate_limiter_flexible = require("rate-limiter-flexible");

// src/common/messages/constants/logs/rate-limiter.ts
var RATE_LIMITER_LOGS = {
  INFRA_DEGRADED: "RedisRateLimiter com erro: Redis n\xE3o dispon\xEDvel, permitindo requisi\xE7\xF5es (fail-open).",
  INFRA_STILL_DEGRADED: "RedisRateLimiter continua degradado: Redis indispon\xEDvel, permitindo requisi\xE7\xF5es (fail-open).",
  INFRA_RECOVERED: "RedisRateLimiter restabelecido: Redis dispon\xEDvel novamente.",
  TOO_MANY_LIMITERS: "ALERTA: Muitos RateLimiters instanciados. Verifique se providers est\xE3o est\xE1ticos.",
  NO_INSTANCE_TO_DESTROY: "Nenhuma inst\xE2ncia de RedisRateLimiter para destruir.",
  HTTP_INFRA_DEGRADED: "Rate limit HTTP degradado: Redis indispon\xEDvel, o limite de entrada est\xE1 sendo IGNORADO (fail-open).",
  HTTP_INFRA_STILL_DEGRADED: "Rate limit HTTP continua degradado: Redis indispon\xEDvel, o limite de entrada segue sendo IGNORADO (fail-open).",
  HTTP_INFRA_RECOVERED: "Rate limit HTTP restabelecido: Redis dispon\xEDvel, o limite de entrada voltou a ser aplicado."
};

// src/infra/rate-limiter/outage-reporter.ts
var DEFAULT_OUTAGE_WARN_INTERVAL_MS = 3e4;
var OutageReporter = class {
  constructor(options) {
    this.options = options;
    this.warnIntervalMs = options.warnIntervalMs ?? DEFAULT_OUTAGE_WARN_INTERVAL_MS;
  }
  options;
  startedAt = null;
  lastWarnAt = 0;
  suppressedLogs = 0;
  warnIntervalMs;
  /** True while an episode is open. Exposed for callers that report health. */
  get degraded() {
    return this.startedAt !== null;
  }
  /** Record a request that had to fall back. Always counts; logs on a schedule. */
  failed(context, error) {
    this.options.onDegraded?.(context);
    const now = Date.now();
    if (this.startedAt === null) {
      this.startEpisode(context, error, now);
      return;
    }
    if (now - this.lastWarnAt >= this.warnIntervalMs) {
      this.warnStillDegraded(context, error, now);
      return;
    }
    this.suppressedLogs += 1;
  }
  /** Record a request that succeeded. Closes the episode if one was open. */
  succeeded(context) {
    if (this.startedAt === null) {
      return;
    }
    this.options.onRecovered?.(context);
    logger.info(
      {
        ...context,
        outageDurationMs: Date.now() - this.startedAt,
        suppressedLogs: this.suppressedLogs
      },
      this.options.messages.recovered
    );
    this.reset();
  }
  /** Drops any open episode without logging a recovery. For teardown only. */
  reset() {
    this.startedAt = null;
    this.lastWarnAt = 0;
    this.suppressedLogs = 0;
  }
  startEpisode(context, error, now) {
    this.startedAt = now;
    this.lastWarnAt = now;
    this.suppressedLogs = 0;
    logger.warn({ ...context, mode: "fail-open", redisOutage: true, err: error }, this.options.messages.degraded);
  }
  warnStillDegraded(context, error, now) {
    logger.warn(
      {
        ...context,
        mode: "fail-open",
        redisOutage: true,
        outageDurationMs: now - (this.startedAt ?? now),
        suppressedLogs: this.suppressedLogs,
        err: error
      },
      this.options.messages.stillDegraded
    );
    this.lastWarnAt = now;
    this.suppressedLogs = 0;
  }
};
function asLoggableError(error) {
  return typeof error === "object" && error !== null ? error : { error };
}

// src/infra/metrics/rate-limiter-metrics.ts
var import_prom_client8 = require("prom-client");
var registry8 = getRegistry();
var collectMetricsRateLimiterConsumed = registry8 ? new import_prom_client8.Counter({
  name: "rate_limiter_consumed_total",
  help: "Successful consume (point granted)",
  labelNames: ["provider"],
  registers: [registry8]
}) : null;
var collectMetricsRateLimiterRejected = registry8 ? new import_prom_client8.Counter({
  name: "rate_limiter_rejected_total",
  help: "Rate limit exceeded (no points remaining)",
  labelNames: ["provider"],
  registers: [registry8]
}) : null;
var collectMetricsRateLimiterInfraDegraded = registry8 ? new import_prom_client8.Counter({
  name: "rate_limiter_infra_degraded_total",
  help: "Fail-open events (Redis down, traffic allowed)",
  labelNames: ["provider"],
  registers: [registry8]
}) : null;
var collectMetricsRateLimiterInfraRecovered = registry8 ? new import_prom_client8.Counter({
  name: "rate_limiter_infra_recovered_total",
  help: "Recovery from degraded state",
  labelNames: ["provider"],
  registers: [registry8]
}) : null;
var collectMetricsHttpRateLimitRedisUp = registry8 ? new import_prom_client8.Gauge({
  name: "http_rate_limit_redis_up",
  help: "1 when Redis can serve ingress rate limiting, 0 while the limit is being skipped",
  labelNames: ["subsystem"],
  registers: [registry8]
}) : null;
var collectMetricsHttpRateLimitDegraded = registry8 ? new import_prom_client8.Counter({
  name: "http_rate_limit_infra_degraded_total",
  help: "Health-probe observations of a Redis that cannot serve ingress rate limiting",
  labelNames: ["subsystem"],
  registers: [registry8]
}) : null;
var collectMetricsHttpRateLimitRecovered = registry8 ? new import_prom_client8.Counter({
  name: "http_rate_limit_infra_recovered_total",
  help: "Transitions of ingress rate limiting back to enforced",
  labelNames: ["subsystem"],
  registers: [registry8]
}) : null;

// src/infra/rate-limiter/redis-rate-limiter.ts
var LIMITER_COUNT_WARN_THRESHOLD = 50;
var DEFAULT_PROVIDER_LIMIT = { points: 10, windowSeconds: 1 };
var RATE_LIMITER_OUTAGE_WARN_INTERVAL_MS = Number(
  process.env.REDIS_LOG_OUTAGE_INTERVAL_MS ?? DEFAULT_OUTAGE_WARN_INTERVAL_MS
);
function isRateLimitRejection(error) {
  return typeof error === "object" && error !== null && "remainingPoints" in error && typeof error.remainingPoints === "number";
}
var RedisRateLimiter = class _RedisRateLimiter {
  static instance;
  /**
   * One episode across every provider: a Redis outage is an outage, and six
   * providers noticing it separately would be six alarms for one fact.
   */
  static outage = new OutageReporter({
    messages: {
      degraded: RATE_LIMITER_LOGS.INFRA_DEGRADED,
      stillDegraded: RATE_LIMITER_LOGS.INFRA_STILL_DEGRADED,
      recovered: RATE_LIMITER_LOGS.INFRA_RECOVERED
    },
    warnIntervalMs: RATE_LIMITER_OUTAGE_WARN_INTERVAL_MS,
    onDegraded: ({ provider }) => collectMetricsRateLimiterInfraDegraded?.inc({ provider: String(provider) }),
    onRecovered: ({ provider }) => collectMetricsRateLimiterInfraRecovered?.inc({ provider: String(provider) })
  });
  redis;
  // 1 limiter por provider
  limiters = /* @__PURE__ */ new Map();
  /**
   * Central de configuração dos providers
   */
  providerConfigs = {
    ["awesomeApiAddressProvider" /* AWESOME_API_ADDRESS */]: {
      points: 5,
      windowSeconds: 1
    },
    ["viacepAddressProvider" /* VIACEP_ADDRESS */]: {
      points: 1,
      windowSeconds: 1
    },
    ["brasilApiAddressProvider" /* BRASIL_API_ADDRESS */]: {
      points: 5,
      windowSeconds: 1
    },
    ["nominatimGeocodingProvider" /* NOMINATIM_GEOCODING */]: {
      points: 1,
      windowSeconds: 1
    },
    ["locationIqGeocodingProvider" /* LOCATION_IQ_GEOCODING */]: {
      points: 2,
      windowSeconds: 1
    },
    // Free (Standard) plan: 40 matrix requests per minute. The 500/day quota is
    // not mirrored here — ORS answers 429 once it is spent, which is RETRYABLE.
    ["openRouteServiceRoutingProvider" /* OPENROUTESERVICE_ROUTING */]: {
      points: 40,
      windowSeconds: 60
    },
    // Free plan: 5 requests per second. The 3000 credits/day quota is not
    // mirrored here — Geoapify answers 429 once it is spent, which is RETRYABLE.
    ["geoapifyRoutingProvider" /* GEOAPIFY_ROUTING */]: {
      points: 5,
      windowSeconds: 1
    },
    // Constant Contact's documented default per API key: 4 requests/second, shared
    // by every worker AND every other consumer of the key — hence global here.
    ["constantContactApi" /* CONSTANT_CONTACT_API */]: {
      points: 4,
      windowSeconds: 1
    }
  };
  constructor(redis) {
    this.redis = redis;
  }
  static getInstance(redis) {
    this.instance ??= new _RedisRateLimiter(redis);
    return this.instance;
  }
  /**
   * Retorna ou cria um RateLimiter para o provider.
   * ❗ Provider PRECISA existir em providerConfigs.
   */
  getLimiter(provider) {
    const config = safeLookup(this.providerConfigs, provider) ?? DEFAULT_PROVIDER_LIMIT;
    const existingLimiter = this.limiters.get(provider);
    if (existingLimiter) {
      return existingLimiter;
    }
    const limiter = new import_rate_limiter_flexible.RateLimiterRedis({
      storeClient: this.redis,
      keyPrefix: `${REDIS_CONSTANTS.KEYS.RATE_LIMIT_PREFIX}${provider}`,
      points: config.points,
      duration: config.windowSeconds,
      execEvenly: false,
      blockDuration: 0
    });
    this.limiters.set(provider, limiter);
    if (this.limiters.size > LIMITER_COUNT_WARN_THRESHOLD) {
      logger.warn(
        { size: this.limiters.size },
        "ALERTA: Muitos RateLimiters instanciados. Verifique se providers est\xE3o est\xE1ticos."
      );
    }
    return limiter;
  }
  /**
   * Consome 1 ponto do Rate Limit do provider.
   * Bucket GLOBAL compartilhado por todas as instâncias.
   */
  async tryConsume(provider) {
    const CONSUMER_KEY = "global";
    try {
      const limiter = this.getLimiter(provider);
      await limiter.consume(CONSUMER_KEY, 1);
      collectMetricsRateLimiterConsumed?.inc({ provider });
      _RedisRateLimiter.outage.succeeded({ provider });
      return true;
    } catch (error) {
      if (isRateLimitRejection(error)) {
        collectMetricsRateLimiterRejected?.inc({ provider });
        return false;
      }
      _RedisRateLimiter.outage.failed({ provider }, asLoggableError(error));
      return true;
    }
  }
  static destroyInstance() {
    this.outage.reset();
    if (!this.instance) {
      logger.debug(RATE_LIMITER_LOGS.NO_INSTANCE_TO_DESTROY);
      return;
    }
    this.instance.destroyRateLimiterMap();
    this.instance = null;
  }
  destroyRateLimiterMap() {
    for (const [provider] of this.limiters.entries()) {
      logger.debug({ provider }, "Limpando RateLimiter do provider.");
    }
    this.limiters.clear();
  }
};

// src/infra/providers/constant-contact/constant-contact-config.ts
var import_zod4 = require("zod");
var ENCRYPTION_KEY_BYTES = 32;
var uuid = import_zod4.z.uuid();
function resolveConstantContactConfig(raw) {
  if (raw.CTCT_ENABLED?.trim() !== "1") {
    return { state: "disabled" };
  }
  const problems = [];
  const required = {
    clientId: requiredValue(raw.CTCT_CLIENT_ID, "CTCT_CLIENT_ID", problems),
    clientSecret: requiredValue(raw.CTCT_CLIENT_SECRET, "CTCT_CLIENT_SECRET", problems),
    listId: requiredListId(raw.CTCT_LIST_ID, problems),
    encryptionKey: decodeKey(raw.CTCT_TOKEN_ENCRYPTION_KEY, problems)
  };
  if (!isComplete(required)) {
    return { state: "misconfigured", problems };
  }
  return { state: "enabled", config: { ...required, refreshTokenSeed: trimmed(raw.CTCT_REFRESH_TOKEN) } };
}
function isComplete(values) {
  return Object.values(values).every((value) => value !== void 0);
}
function resolveMarketingListId(raw) {
  const value = trimmed(raw.CTCT_LIST_ID)?.toLowerCase();
  return value && uuid.safeParse(value).success ? value : null;
}
function trimmed(value) {
  return value?.trim() || void 0;
}
function requiredValue(value, name, problems) {
  const result = trimmed(value);
  if (!result) problems.push(`${name} is missing`);
  return result;
}
function requiredListId(value, problems) {
  const listId = resolveMarketingListId({ CTCT_LIST_ID: value });
  if (!listId) problems.push(trimmed(value) ? "CTCT_LIST_ID is not a UUID" : "CTCT_LIST_ID is missing");
  return listId ?? void 0;
}
function decodeKey(value, problems) {
  const encoded = trimmed(value);
  if (!encoded) {
    problems.push("CTCT_TOKEN_ENCRYPTION_KEY is missing");
    return void 0;
  }
  const key = Buffer.from(encoded, "base64");
  if (key.length !== ENCRYPTION_KEY_BYTES) {
    problems.push("CTCT_TOKEN_ENCRYPTION_KEY must be 32 bytes, base64-encoded");
    return void 0;
  }
  return key;
}
function reportConstantContactConfig(resolution, log) {
  if (resolution.state === "misconfigured") {
    log.warn(
      { problems: resolution.problems },
      "Constant Contact desativada: corrija as vari\xE1veis listadas e reinicie. O formul\xE1rio continua funcionando e os opt-ins seguem gravados."
    );
    return;
  }
  if (resolution.state === "enabled") {
    log.info({ listId: resolution.config.listId }, "Constant Contact ativa: sincroniza\xE7\xE3o de opt-ins pelo worker");
    return;
  }
  log.info({}, "Constant Contact desligada (CTCT_ENABLED\u22601): nenhuma chamada ao provedor");
}

// src/infra/providers/constant-contact/constant-contact-http.ts
var import_axios2 = require("axios");

// src/infra/providers/constant-contact/errors/constant-contact-error.ts
var RETRYABLE_REASONS = [
  "provider_unavailable",
  "timeout",
  "network_error",
  "throttled",
  "refresh_in_progress",
  "token_store_unavailable",
  /** Our own shared 4 requests/second is spent; nothing was sent. */
  "rate_limited_locally",
  /** Redis cannot count requests, so none is sent. */
  "gate_unavailable",
  /** This worker is stopping; another one, or its next run, takes over. */
  "shutting_down",
  "quota_exceeded"
];
var PAUSING_REASONS = [
  "invalid_grant",
  "invalid_client",
  "missing_refresh_token",
  "token_request_rejected",
  "token_store_unreadable",
  "unauthorized"
];
var retryable = new Set(RETRYABLE_REASONS);
var pausing = new Set(PAUSING_REASONS);
var ConstantContactError = class extends InfrastructureError {
  reason;
  httpStatus;
  errorKeys;
  retryAfterMs;
  pausesIntegration;
  constructor(reason, details = {}) {
    super(
      { code: `CONSTANT_CONTACT_${reason.toUpperCase()}`, message: `Constant Contact: ${reason}` },
      void 0,
      "SERVICE_UNAVAILABLE" /* SERVICE_UNAVAILABLE */,
      retryable.has(reason) ? "RETRYABLE" /* RETRYABLE */ : "PERMANENT" /* PERMANENT */,
      "provider_error" /* PROVIDER_ERROR */
    );
    this.name = "ConstantContactError";
    this.reason = reason;
    this.httpStatus = details.httpStatus;
    this.errorKeys = details.errorKeys;
    this.retryAfterMs = details.retryAfterMs;
    this.pausesIntegration = pausing.has(reason);
  }
};

// src/infra/providers/constant-contact/constant-contact-http.ts
var CTCT_HTTP_DEFAULTS = {
  maxRedirects: 0,
  validateStatus: () => true
};
var TIMEOUT_CODES = /* @__PURE__ */ new Set(["ECONNABORTED", "ETIMEDOUT"]);
var RETRY_AFTER_MAX_MS = 60 * 60 * 1e3;
var ERROR_KEY = /^[A-Za-z0-9._-]{1,100}$/;
var MAX_ERROR_KEYS = 5;
function transportFailure(error) {
  const code = (0, import_axios2.isAxiosError)(error) ? error.code : void 0;
  return new ConstantContactError(code && TIMEOUT_CODES.has(code) ? "timeout" : "network_error");
}
function parseRetryAfter(value, nowMs) {
  if (typeof value !== "string" || value.trim() === "") return void 0;
  const trimmed2 = value.trim();
  const ms5 = /^\d+$/.test(trimmed2) ? Number(trimmed2) * 1e3 : Date.parse(trimmed2) - nowMs;
  return Number.isFinite(ms5) && ms5 > 0 ? Math.min(ms5, RETRY_AFTER_MAX_MS) : void 0;
}
function safeErrorKeys(data) {
  if (!Array.isArray(data)) return void 0;
  const keys = data.map(
    (entry) => entry && typeof entry === "object" ? entry.error_key : void 0
  ).filter((key) => typeof key === "string" && ERROR_KEY.test(key)).slice(0, MAX_ERROR_KEYS);
  return keys.length > 0 ? keys : void 0;
}
function headerValue(headers, name) {
  return headers && typeof headers === "object" ? headers[name] : void 0;
}

// src/infra/providers/constant-contact/constant-contact-api-client.ts
var CTCT_API_BASE = "https://api.cc.email";
var MAX_LIST_PAGES = 20;
var ConstantContactApiClient = class {
  constructor(http, admission, now = Date.now, baseUrl = CTCT_API_BASE) {
    this.http = http;
    this.admission = admission;
    this.now = now;
    this.baseUrl = baseUrl;
  }
  http;
  admission;
  now;
  baseUrl;
  async signUp(accessToken, request) {
    const response = await this.send(
      () => this.http.post(`${this.baseUrl}/v3/contacts/sign_up_form`, signUpBody(request), this.config(accessToken))
    );
    if (isErr(response)) return response;
    const { status, data } = response.value;
    if (status !== 200 && status !== 201) return err(this.classify(response.value));
    return ok(readSignUp(status, data));
  }
  async getList(accessToken, listId) {
    const response = await this.get(accessToken, `/v3/contact_lists/${encodeURIComponent(listId)}`);
    if (isErr(response)) return response;
    const data = response.value;
    return typeof data.list_id === "string" && typeof data.name === "string" ? ok({ listId: data.list_id, name: data.name }) : err(new ConstantContactError("unexpected_response"));
  }
  /** Whether the id appears in the active-lists collection, following pagination on this host only. */
  async isListActive(accessToken, listId) {
    let path = "/v3/contact_lists?status=active&limit=500";
    let pages = 0;
    while (path !== null) {
      if (pages >= MAX_LIST_PAGES) return err(new ConstantContactError("unexpected_response"));
      pages += 1;
      const page = await this.listPage(accessToken, path, listId);
      if (isErr(page)) return page;
      if (page.value.found) return ok(true);
      path = page.value.next;
    }
    return ok(false);
  }
  async listPage(accessToken, path, listId) {
    const response = await this.get(accessToken, path);
    return isErr(response) ? response : readListsPage(response.value, listId);
  }
  /**
   * Who this person is to the account right now, unsubscribed and deleted contacts
   * included. An unsubscribed contact still lists its memberships, so `permission`
   * must be read before `onList`. The address travels in the query string; that URL
   * is never logged.
   */
  async findContact(accessToken, email, listId) {
    const query = new URLSearchParams({ email, status: "all", include: "list_memberships" });
    const response = await this.get(accessToken, `/v3/contacts?${query.toString()}`);
    if (isErr(response)) return response;
    return ok(readContact(response.value, listId));
  }
  async get(accessToken, path) {
    const response = await this.send(() => this.http.get(`${this.baseUrl}${path}`, this.config(accessToken)));
    if (isErr(response)) return response;
    return response.value.status === 200 ? ok(response.value.data) : err(this.classify(response.value));
  }
  async send(request) {
    const admitted = await this.admission.admit();
    if (isErr(admitted)) return admitted;
    try {
      return ok(await request());
    } catch (error) {
      return err(transportFailure(error));
    }
  }
  classify(response) {
    const httpStatus = response.status;
    const errorKeys = safeErrorKeys(response.data);
    if (httpStatus === 429) return this.classifyTooManyRequests(response, errorKeys);
    if (httpStatus >= 500) return new ConstantContactError("provider_unavailable", { httpStatus });
    return new ConstantContactError(STATUS_REASONS.get(httpStatus) ?? "unexpected_response", { httpStatus, errorKeys });
  }
  classifyTooManyRequests(response, errorKeys) {
    if (errorKeys?.includes("quota_exceeded")) {
      return new ConstantContactError("quota_exceeded", {
        httpStatus: 429,
        retryAfterMs: msUntilNextUtcMidnight(this.now())
      });
    }
    const retryAfterMs = parseRetryAfter(headerValue(response.headers, "retry-after"), this.now());
    return new ConstantContactError("throttled", { httpStatus: 429, retryAfterMs });
  }
  config(accessToken) {
    return {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json"
      }
    };
  }
};
function signUpBody(request) {
  const body = { email_address: request.email };
  if (request.firstName) body.first_name = request.firstName;
  if (request.lastName) body.last_name = request.lastName;
  body.list_memberships = [request.listId];
  return body;
}
function readSignUp(status, data) {
  const outcome = status === 201 ? "created" : "updated";
  const action = data && typeof data === "object" ? data.action : void 0;
  return { outcome, actionConflict: action !== void 0 && action !== outcome };
}
var STATUS_REASONS = /* @__PURE__ */ new Map([
  [400, "validation_rejected"],
  [422, "validation_rejected"],
  [401, "access_token_rejected"],
  [403, "target_forbidden"],
  [404, "target_not_found"]
]);
function asObject(value) {
  return value && typeof value === "object" ? value : {};
}
function readListsPage(data, listId) {
  const page = asObject(data);
  const lists = Array.isArray(page.lists) ? page.lists : [];
  if (lists.some((list) => asObject(list).list_id === listId)) return ok({ found: true, next: null });
  const next = nextPath(asObject(asObject(page._links).next).href);
  return isErr(next) ? next : ok({ found: false, next: next.value });
}
function readContact(data, listId) {
  const contacts = asObject(data).contacts;
  if (!Array.isArray(contacts) || contacts.length === 0) return { found: false };
  const contact = asObject(contacts[0]);
  const memberships = Array.isArray(contact.list_memberships) ? contact.list_memberships : [];
  const email = asObject(contact.email_address);
  return {
    found: true,
    onList: memberships.includes(listId),
    permission: typeof email.permission_to_send === "string" ? email.permission_to_send : null,
    optedOutAt: readDate(email.opt_out_date)
  };
}
function readDate(value) {
  const date = new Date(typeof value === "string" ? value : Number.NaN);
  return Number.isNaN(date.getTime()) ? null : date;
}
function nextPath(href) {
  if (href === void 0 || href === null || href === "") return ok(null);
  return typeof href === "string" && href.startsWith("/v3/") ? ok(href) : err(new ConstantContactError("unexpected_response"));
}
function msUntilNextUtcMidnight(nowMs) {
  const now = new Date(nowMs);
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - nowMs;
}

// src/infra/providers/constant-contact/constant-contact-admission.ts
var CTCT_DAILY_LIMIT = 1e4;
var COUNTER_GRACE_MS = 60 * 60 * 1e3;
var TURN_TRIES = 5;
var TURN_WAIT_MS = 300;
var ConstantContactAdmission = class {
  constructor(redis, perSecond, now = Date.now, sleep = (ms5) => new Promise((resolve) => setTimeout(resolve, ms5))) {
    this.redis = redis;
    this.perSecond = perSecond;
    this.now = now;
    this.sleep = sleep;
  }
  redis;
  perSecond;
  now;
  sleep;
  async admit() {
    try {
      return await this.waitForTurn() ? await this.countToday() : err(new ConstantContactError("rate_limited_locally"));
    } catch {
      return err(new ConstantContactError("gate_unavailable"));
    }
  }
  async waitForTurn() {
    for (let attempt = 1; attempt <= TURN_TRIES; attempt++) {
      if (await this.perSecond()) return true;
      if (attempt < TURN_TRIES) await this.sleep(TURN_WAIT_MS);
    }
    return false;
  }
  async countToday() {
    const now = this.now();
    const key = `ctct:requests:${new Date(now).toISOString().slice(0, 10)}`;
    const count = await this.increment(key, now + msUntilNextUtcMidnight(now) + COUNTER_GRACE_MS);
    return count > CTCT_DAILY_LIMIT ? err(new ConstantContactError("quota_exceeded", { retryAfterMs: msUntilNextUtcMidnight(now) })) : ok(void 0);
  }
  /** One transaction, so a worker cut off halfway cannot leave a counter that never expires. */
  async increment(key, expiresAt) {
    const replies = await this.redis.multi().incr(key).pexpireat(key, expiresAt).exec();
    const [error, count] = replies?.[0] ?? [];
    if (error || typeof count !== "number") throw error ?? new Error("Redis did not count the request");
    return count;
  }
};

// src/infra/providers/constant-contact/constant-contact-oauth-client.ts
var CTCT_TOKEN_URL = "https://authz.constantcontact.com/oauth2/default/v1/token";
var ConstantContactOAuthClient = class {
  constructor(http, credentials, now = Date.now, tokenUrl = CTCT_TOKEN_URL) {
    this.http = http;
    this.credentials = credentials;
    this.now = now;
    this.tokenUrl = tokenUrl;
  }
  http;
  credentials;
  now;
  tokenUrl;
  async refresh(refreshToken) {
    return this.request(new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }));
  }
  /** Used once, by the bootstrap script, to turn an authorization code into tokens. */
  async exchangeCode(code, redirectUri) {
    return this.request(new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri }));
  }
  async request(form) {
    const basic = Buffer.from(`${this.credentials.clientId}:${this.credentials.clientSecret}`).toString("base64");
    let response;
    try {
      response = await this.http.post(this.tokenUrl, form.toString(), {
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json"
        }
      });
    } catch (error) {
      return err(transportFailure(error));
    }
    return response.status >= 200 && response.status < 300 ? parseGrant(response.data) : err(
      classifyTokenFailure(
        response.status,
        response.data,
        headerValue(response.headers, "retry-after"),
        this.now()
      )
    );
  }
};
function parseGrant(data) {
  const body = data && typeof data === "object" ? data : {};
  const accessToken = nonBlankString(body.access_token);
  const expiresInSec = positiveSeconds(body.expires_in);
  if (!accessToken || expiresInSec === void 0) {
    return err(new ConstantContactError("invalid_token_response"));
  }
  const refreshToken = nonBlankString(body.refresh_token);
  return ok({ accessToken, expiresInMs: expiresInSec * 1e3, ...refreshToken && { refreshToken } });
}
function nonBlankString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : void 0;
}
function positiveSeconds(value) {
  if (typeof value !== "number" && typeof value !== "string") return void 0;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : void 0;
}
function classifyTokenFailure(status, data, retryAfter, nowMs) {
  if (status === 429) {
    return new ConstantContactError("throttled", {
      httpStatus: status,
      retryAfterMs: parseRetryAfter(retryAfter, nowMs)
    });
  }
  if (status >= 500) return new ConstantContactError("provider_unavailable", { httpStatus: status });
  const oauthError = data && typeof data === "object" ? data.error : void 0;
  return new ConstantContactError(tokenRejectionReason(status, oauthError), { httpStatus: status });
}
function tokenRejectionReason(status, oauthError) {
  if (status === 401 || oauthError === "invalid_client") return "invalid_client";
  if (oauthError === "invalid_grant") return "invalid_grant";
  return status >= 400 ? "token_request_rejected" : "unexpected_response";
}

// src/infra/providers/constant-contact/constant-contact-token-manager.ts
var LAST_MINUTE_MS = 6e4;
var RENEW_AHEAD_MS = 60 * 60 * 1e3;
var SAVE_TRIES = 3;
var SAVE_RETRY_MS = 200;
var ConstantContactTokenManager = class {
  constructor(deps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms5) => new Promise((resolve) => setTimeout(resolve, ms5)));
  }
  deps;
  current = null;
  /** Refused by the API before its expiry, though the database may still hold it as valid. */
  refusedToken = null;
  /** Renewed but not saved yet: the only copy, so it must be used and saved again. */
  unsaved = null;
  inflight = null;
  now;
  sleep;
  async getAccessToken() {
    const usable = this.usable(this.current, LAST_MINUTE_MS);
    if (usable) return ok(usable);
    const tokens = await this.obtain(LAST_MINUTE_MS);
    return isErr(tokens) ? tokens : ok(tokens.value.access?.token ?? "");
  }
  async renewAhead() {
    if (this.unsaved) await this.save(this.unsaved.tokens, this.unsaved.version);
    const tokens = await this.obtain(RENEW_AHEAD_MS);
    return isErr(tokens) ? tokens : ok(void 0);
  }
  /** After a 401. A no-op when this worker has already moved on to another token. */
  invalidate(refusedToken) {
    if (this.current?.access?.token === refusedToken) {
      this.current = null;
      this.refusedToken = refusedToken;
    }
  }
  /** One request at a time per process, shared by every caller waiting for it. */
  obtain(marginMs) {
    this.inflight ??= this.sharedOrRenewed(marginMs).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }
  async sharedOrRenewed(marginMs) {
    const shared = await this.shared(marginMs);
    if (isErr(shared) || shared.value.usable) return shared;
    const lock = await this.deps.lock.acquire();
    if (!lock) return err(new ConstantContactError("refresh_in_progress"));
    try {
      const latest = await this.shared(marginMs);
      if (isErr(latest) || latest.value.usable) return latest;
      return await this.renew(latest.value.stored);
    } finally {
      await this.deps.lock.release(lock);
    }
  }
  /** What the database holds, adopted when its access token is good for long enough. */
  async shared(marginMs) {
    const stored = await this.deps.store.load();
    if (isErr(stored)) return stored;
    const usable = this.usable(stored.value, marginMs) !== null;
    if (usable) this.current = stored.value;
    const tokens = stored.value ?? { refreshToken: "", access: null, renewedAt: null };
    return ok({ ...tokens, usable, stored: stored.value });
  }
  async renew(stored) {
    const source = this.source(stored);
    if (!source) return err(new ConstantContactError("missing_refresh_token"));
    const renewed = await this.renewWith(source);
    if (!isErr(renewed) || renewed.error.reason !== "invalid_grant") return renewed;
    const another = await this.anotherSource(source.refreshToken);
    return another ? this.renewWith(another) : renewed;
  }
  source(stored) {
    const newestFirst = [this.unsaved?.tokens.refreshToken, stored?.refreshToken, this.deps.seed];
    const refreshToken = newestFirst.find(Boolean);
    return refreshToken ? { refreshToken, version: stored ? stored.version : null } : null;
  }
  async renewWith({ refreshToken, version }) {
    const grant = await this.deps.oauth.refresh(refreshToken);
    if (isErr(grant)) return grant;
    const renewedAt = this.now();
    const tokens = {
      refreshToken: grant.value.refreshToken ?? refreshToken,
      access: { token: grant.value.accessToken, expiresAt: new Date(renewedAt + grant.value.expiresInMs) },
      renewedAt: new Date(renewedAt)
    };
    this.current = tokens;
    await this.save(tokens, version);
    return ok(this.current);
  }
  /** After a refusal: a token saved meanwhile by another worker, or a new one put in the settings. */
  async anotherSource(refused) {
    const latest = await this.deps.store.load();
    if (isErr(latest)) return null;
    const refreshToken = [latest.value?.refreshToken, this.deps.seed].find((token) => token && token !== refused);
    if (!refreshToken) return null;
    logger.warn("Constant Contact recusou o refresh token; tentando o mais recente salvo ou configurado");
    return { refreshToken, version: latest.value?.version ?? null };
  }
  async save(tokens, version) {
    for (let attempt = 1; attempt <= SAVE_TRIES; attempt++) {
      const saved = await this.deps.store.save(tokens, version);
      if (!isErr(saved)) {
        this.unsaved = null;
        if (saved.value === null) await this.adoptWinner();
        return;
      }
      if (attempt < SAVE_TRIES) await this.sleep(SAVE_RETRY_MS * attempt);
    }
    this.unsaved = { tokens, version };
    logger.error(
      "Constant Contact: tokens renovados ainda n\xE3o foram salvos no banco; a pr\xF3xima varredura tenta de novo"
    );
  }
  /** Another worker saved first: everyone uses theirs. */
  async adoptWinner() {
    const winner = await this.deps.store.load();
    if (!isErr(winner) && this.usable(winner.value, LAST_MINUTE_MS)) this.current = winner.value;
  }
  /** The access token, when it was not refused and lasts beyond the margin. */
  usable(tokens, marginMs) {
    if (!tokens?.access || tokens.access.token === this.refusedToken) return null;
    const remainingMs = tokens.access.expiresAt.getTime() - this.now();
    return remainingMs > Math.min(marginMs, lifetimeMs(tokens.access.expiresAt, tokens.renewedAt) / 4) ? tokens.access.token : null;
  }
};
function lifetimeMs(expiresAt, renewedAt) {
  return expiresAt.getTime() - (renewedAt?.getTime() ?? 0);
}

// src/infra/providers/constant-contact/constant-contact-list-preflight.ts
var CTCT_EXPECTED_LIST_NAME = "ApologetIA";
var VERIFIED_FOR_MS = 10 * 60 * 1e3;
var ConstantContactListPreflight = class {
  constructor(api, listId, now = Date.now) {
    this.api = api;
    this.listId = listId;
    this.now = now;
  }
  api;
  listId;
  now;
  verifiedUntil = 0;
  async verify(accessToken) {
    if (this.now() < this.verifiedUntil) return ok(void 0);
    const matched = await this.check(accessToken);
    if (isErr(matched)) return matched;
    if (!matched.value) return err(new ConstantContactError("target_mismatch"));
    this.verifiedUntil = this.now() + VERIFIED_FOR_MS;
    return ok(void 0);
  }
  /** Whether id, exact name and active status all match; a provider failure is returned as is. */
  async check(accessToken) {
    const list = await this.api.getList(accessToken, this.listId);
    if (isErr(list)) return list;
    if (list.value.listId !== this.listId || list.value.name !== CTCT_EXPECTED_LIST_NAME) return ok(false);
    return this.api.isListActive(accessToken, this.listId);
  }
};

// src/infra/providers/constant-contact/token-cipher.ts
var import_node_crypto2 = require("crypto");
var ALGORITHM = "aes-256-gcm";
var IV_BYTES = 12;
var AUTH_TAG_BYTES = 16;
function encryptSecret(plaintext, key, associatedData) {
  const iv = (0, import_node_crypto2.randomBytes)(IV_BYTES);
  const cipher = (0, import_node_crypto2.createCipheriv)(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
  cipher.setAAD(Buffer.from(associatedData, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64")
  };
}
function decryptSecret(sealed, key, associatedData) {
  const decipher = (0, import_node_crypto2.createDecipheriv)(ALGORITHM, key, Buffer.from(sealed.iv, "base64"), {
    authTagLength: AUTH_TAG_BYTES
  });
  decipher.setAAD(Buffer.from(associatedData, "utf8"));
  decipher.setAuthTag(Buffer.from(sealed.authTag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "base64")), decipher.final()]).toString("utf8");
}

// src/infra/providers/constant-contact/encrypted-token-store.ts
var CTCT_CREDENTIAL_ID = "default";
var REFRESH_PURPOSE = `constant-contact:${CTCT_CREDENTIAL_ID}`;
var ACCESS_PURPOSE = `${REFRESH_PURPOSE}:access`;
var EncryptedTokenStore = class {
  constructor(repository, key) {
    this.repository = repository;
    this.key = key;
  }
  repository;
  key;
  async load() {
    const stored = await this.repository.load(CTCT_CREDENTIAL_ID);
    if (isErr(stored)) return err(new ConstantContactError("token_store_unavailable"));
    if (!stored.value) return ok(null);
    const { refresh, access, renewedAt, version } = stored.value;
    try {
      return ok({
        refreshToken: decryptSecret(refresh, this.key, REFRESH_PURPOSE),
        access: access && {
          token: decryptSecret(access.sealed, this.key, ACCESS_PURPOSE),
          expiresAt: access.expiresAt
        },
        renewedAt,
        version
      });
    } catch {
      return err(new ConstantContactError("token_store_unreadable"));
    }
  }
  /** Compare-and-swap; `null` means another worker saved first. */
  async save(tokens, expectedVersion) {
    const saved = await this.repository.save(
      CTCT_CREDENTIAL_ID,
      {
        refresh: encryptSecret(tokens.refreshToken, this.key, REFRESH_PURPOSE),
        access: tokens.access && {
          sealed: encryptSecret(tokens.access.token, this.key, ACCESS_PURPOSE),
          expiresAt: tokens.access.expiresAt
        },
        renewedAt: tokens.renewedAt
      },
      expectedVersion
    );
    return isErr(saved) ? err(new ConstantContactError("token_store_unavailable")) : ok(saved.value);
  }
  /** Stores the refresh token of a new approval over whatever is there, readable or not. */
  async authorize(refreshToken) {
    const current = await this.repository.load(CTCT_CREDENTIAL_ID);
    if (isErr(current)) return err(new ConstantContactError("token_store_unavailable"));
    const saved = await this.save({ refreshToken, access: null, renewedAt: null }, current.value?.version ?? null);
    if (isErr(saved)) return saved;
    return saved.value === null ? err(new ConstantContactError("token_store_unavailable")) : ok(void 0);
  }
};

// src/modules/marketing/repositories/prisma-marketing-consent.repository.ts
var import_client4 = require("@prisma/client");

// src/modules/marketing/repositories/marketing-consent-repository.interface.ts
var LEASE_MS = 2 * 60 * 1e3;

// src/modules/marketing/repositories/prisma-marketing-consent.repository.ts
var NOW = import_client4.Prisma.sql`(clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)`;
var milliseconds = (ms5) => import_client4.Prisma.sql`${ms5} * interval '1 millisecond'`;
var IS_DUE = import_client4.Prisma.sql`status IN ('PENDING', 'PROCESSING') AND next_attempt_at <= ${NOW}`;
var DUE_COLUMNS = import_client4.Prisma.sql`public_id AS "publicId", next_attempt_at AS "nextAttemptAt"`;
var PrismaMarketingConsentRepository = class {
  constructor(dbContext) {
    this.dbContext = dbContext;
  }
  dbContext;
  // Every failure here is infrastructure: a DatabaseQueryError.
  errorMapper = new PrismaErrorMapper({});
  async create(input) {
    return this.run(async (db) => {
      await db.$executeRaw`
        UPDATE marketing_consents
           SET status = 'SUPERSEDED', last_reason = 'newer_opt_in', finished_at = ${NOW}, updated_at = ${NOW}
         WHERE status = 'PENDING' AND email = ${input.email} AND list_id = ${input.listId}`;
      return db.marketingConsent.create({ data: input, select: { publicId: true, nextAttemptAt: true } });
    });
  }
  async claim(publicId, crashWaitsMs2) {
    return this.run(async (db) => {
      const lease = import_client4.Prisma.sql`${NOW} + ${milliseconds(LEASE_MS)}`;
      const crashWait = import_client4.Prisma.sql`(${crashWaitsMs2}::float8[])[LEAST(attempts + 1, ${crashWaitsMs2.length})]`;
      const claimed = await db.$queryRaw`
        UPDATE marketing_consents
           SET status = 'PROCESSING', attempts = attempts + 1, lease_until = ${lease},
               next_attempt_at = ${lease} + ${milliseconds(crashWait)}, updated_at = ${NOW}
         WHERE public_id = ${publicId} AND ${IS_DUE}
        RETURNING public_id AS "publicId", lease_until AS lease, attempts AS tries, email,
                  first_name AS "firstName", last_name AS "lastName", list_id AS "listId",
                  consented_at AS "consentedAt"`;
      const signup = claimed.at(0);
      if (signup) return { claimed: true, signup };
      const waiting = await db.marketingConsent.findFirst({
        where: { publicId, status: { in: ["PENDING", "PROCESSING"] } },
        select: { nextAttemptAt: true }
      });
      return waiting ? { claimed: false, reason: "not_due", nextAttemptAt: waiting.nextAttemptAt } : { claimed: false, reason: "nothing_to_do" };
    });
  }
  async finish({ publicId, lease }, outcome) {
    return this.run(async (db) => {
      const updated = await db.$executeRaw`
        UPDATE marketing_consents
           SET status = ${outcome.status}::"MarketingConsentStatus", last_reason = ${outcome.reason},
               last_http_status = ${outcome.httpStatus}, lease_until = NULL,
               finished_at = ${NOW}, updated_at = ${NOW}
         WHERE public_id = ${publicId} AND lease_until = ${lease}`;
      return updated === 1;
    });
  }
  async release({ publicId, lease }, wait) {
    return this.run(async (db) => {
      const released = await db.$queryRaw`
        UPDATE marketing_consents
           SET status = 'PENDING', lease_until = NULL, attempts = attempts - ${wait.countsAsTry ? 0 : 1},
               next_attempt_at = ${NOW} + ${milliseconds(wait.delayMs)},
               last_reason = ${wait.reason}, last_http_status = ${wait.httpStatus}, updated_at = ${NOW}
         WHERE public_id = ${publicId} AND lease_until = ${lease}
        RETURNING ${DUE_COLUMNS}`;
      return released.at(0) ?? null;
    });
  }
  async findDue(limit) {
    return this.run(
      (db) => db.$queryRaw`
        SELECT ${DUE_COLUMNS} FROM marketing_consents WHERE ${IS_DUE} ORDER BY next_attempt_at LIMIT ${limit}`
    );
  }
  async oldestDueMs() {
    return this.run(async (db) => {
      const [row] = await db.$queryRaw`
        SELECT COALESCE(EXTRACT(EPOCH FROM ${NOW} - MIN(next_attempt_at)) * 1000, 0)::float8 AS waited
          FROM marketing_consents WHERE ${IS_DUE}`;
      return row.waited;
    });
  }
  async list(filter) {
    return this.run(async (db) => {
      const rows = await db.marketingConsent.findMany({
        where: { status: filter.status },
        orderBy: { id: "asc" },
        take: filter.limit,
        select: {
          publicId: true,
          status: true,
          attempts: true,
          consentedAt: true,
          nextAttemptAt: true,
          lastReason: true,
          lastHttpStatus: true
        }
      });
      return rows.map(({ attempts, ...row }) => ({ ...row, tries: attempts }));
    });
  }
  async revive(target, limit) {
    const which = target === "all_dead" ? import_client4.Prisma.empty : import_client4.Prisma.sql`AND public_id = ${target.publicId}`;
    return this.run(
      (db) => db.$queryRaw`
        UPDATE marketing_consents
           SET status = 'PENDING', attempts = 0, next_attempt_at = ${NOW}, finished_at = NULL,
               last_reason = 'manual_retry', updated_at = ${NOW}
         WHERE id IN (SELECT id FROM marketing_consents WHERE status = 'DEAD' ${which} ORDER BY id LIMIT ${limit})
        RETURNING ${DUE_COLUMNS}`
    );
  }
  async eraseFinished(keepMs, limit) {
    const expired = Object.entries(keepMs).map(
      ([status, ms5]) => import_client4.Prisma.sql`(status = ${status}::"MarketingConsentStatus" AND finished_at < ${NOW} - ${milliseconds(ms5)})`
    );
    return this.run(
      (db) => db.$executeRaw`
        DELETE FROM marketing_consents
         WHERE id IN (SELECT id FROM marketing_consents WHERE ${import_client4.Prisma.join(expired, " OR ")} ORDER BY id LIMIT ${limit})`
    );
  }
  async run(operation) {
    try {
      return ok(await operation(this.dbContext.client));
    } catch (error) {
      return err(this.errorMapper.map(error));
    }
  }
};

// src/modules/marketing/repositories/prisma-constant-contact-credential.repository.ts
var import_client5 = require("@prisma/client");
var UNIQUE_VIOLATION = "P2002";
var PrismaConstantContactCredentialRepository = class {
  constructor(prisma2) {
    this.prisma = prisma2;
  }
  prisma;
  // Every failure is infrastructure: a DatabaseQueryError, sanitised by the handler.
  errorMapper = new PrismaErrorMapper({});
  async load(id) {
    try {
      const row = await this.prisma.constantContactCredential.findUnique({ where: { id } });
      return ok(row ? fromRow(row) : null);
    } catch (error) {
      return err(this.errorMapper.map(error));
    }
  }
  async save(id, credential, expectedVersion) {
    try {
      return ok(
        expectedVersion === null ? await this.insertFirst(id, credential) : await this.replace(id, credential, expectedVersion)
      );
    } catch (error) {
      return err(this.errorMapper.map(error));
    }
  }
  async insertFirst(id, credential) {
    try {
      const row = await this.prisma.constantContactCredential.create({ data: { id, ...toRow(credential), version: 1 } });
      return row.version;
    } catch (error) {
      if (error instanceof import_client5.Prisma.PrismaClientKnownRequestError && error.code === UNIQUE_VIOLATION) return null;
      throw error;
    }
  }
  async replace(id, credential, expectedVersion) {
    const { count } = await this.prisma.constantContactCredential.updateMany({
      where: { id, version: expectedVersion },
      data: { ...toRow(credential), version: expectedVersion + 1 }
    });
    return count === 1 ? expectedVersion + 1 : null;
  }
};
function toRow({ refresh, access, renewedAt }) {
  return { ...refresh, ...accessColumns(access), renewedAt };
}
function accessColumns(access) {
  if (!access) return { accessCiphertext: null, accessIv: null, accessAuthTag: null, accessExpiresAt: null };
  const { ciphertext, iv, authTag } = access.sealed;
  return { accessCiphertext: ciphertext, accessIv: iv, accessAuthTag: authTag, accessExpiresAt: access.expiresAt };
}
function fromRow(row) {
  const { accessCiphertext, accessIv, accessAuthTag, accessExpiresAt } = row;
  return {
    refresh: { ciphertext: row.ciphertext, iv: row.iv, authTag: row.authTag },
    access: accessCiphertext && accessIv && accessAuthTag && accessExpiresAt ? {
      sealed: { ciphertext: accessCiphertext, iv: accessIv, authTag: accessAuthTag },
      expiresAt: accessExpiresAt
    } : null,
    renewedAt: row.renewedAt,
    version: row.version
  };
}

// src/modules/marketing/repositories/prisma-marketing-queue-control.repository.ts
var import_client6 = require("@prisma/client");
var ROW = "default";
var NOW2 = import_client6.Prisma.sql`(clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)`;
var PrismaMarketingQueueControlRepository = class {
  constructor(prisma2) {
    this.prisma = prisma2;
  }
  prisma;
  errorMapper = new PrismaErrorMapper({});
  async gate() {
    return this.run(async () => {
      const row = await this.read();
      return row ? toGate(row) : { open: true };
    });
  }
  async pausedByHandForMs() {
    return this.run(async () => (await this.read())?.byHandMs ?? 0);
  }
  async pauseFor(ms5, reason) {
    const until = import_client6.Prisma.sql`${NOW2} + ${ms5} * interval '1 millisecond'`;
    return this.run(async () => {
      await this.prisma.$executeRaw`
        INSERT INTO marketing_queue_control AS control (id, paused_until, pause_reason, updated_at)
        VALUES (${ROW}, ${until}, ${reason}, ${NOW2})
        ON CONFLICT (id) DO UPDATE
           SET paused_until = EXCLUDED.paused_until, pause_reason = EXCLUDED.pause_reason, updated_at = ${NOW2}
         WHERE control.paused_until IS NULL OR control.paused_until < EXCLUDED.paused_until`;
    });
  }
  async liftAutomaticPause() {
    return this.run(async () => {
      await this.prisma.$executeRaw`
        UPDATE marketing_queue_control
           SET paused_until = NULL, pause_reason = NULL, consecutive_failures = 0, updated_at = ${NOW2}
         WHERE id = ${ROW}`;
    });
  }
  async pauseByHand() {
    return this.run(async () => {
      await this.prisma.$executeRaw`
        INSERT INTO marketing_queue_control AS control (id, manually_paused_at, updated_at)
        VALUES (${ROW}, ${NOW2}, ${NOW2})
        ON CONFLICT (id) DO UPDATE
           SET manually_paused_at = COALESCE(control.manually_paused_at, EXCLUDED.manually_paused_at),
               updated_at = ${NOW2}`;
    });
  }
  async resume() {
    return this.run(async () => {
      await this.prisma.$executeRaw`
        UPDATE marketing_queue_control
           SET manually_paused_at = NULL, paused_until = NULL, pause_reason = NULL,
               consecutive_failures = 0, updated_at = ${NOW2}
         WHERE id = ${ROW}`;
    });
  }
  async recordFailure() {
    return this.run(async () => {
      const [row] = await this.prisma.$queryRaw`
        INSERT INTO marketing_queue_control AS control (id, consecutive_failures, updated_at)
        VALUES (${ROW}, 1, ${NOW2})
        ON CONFLICT (id) DO UPDATE
           SET consecutive_failures = control.consecutive_failures + 1, updated_at = ${NOW2}
        RETURNING consecutive_failures AS failures`;
      return row.failures;
    });
  }
  async recordSuccess() {
    return this.run(async () => {
      await this.prisma.$executeRaw`
        UPDATE marketing_queue_control SET consecutive_failures = 0, updated_at = ${NOW2}
         WHERE id = ${ROW} AND consecutive_failures > 0`;
    });
  }
  async read() {
    const [row] = await this.prisma.$queryRaw`
      SELECT (EXTRACT(EPOCH FROM ${NOW2} - manually_paused_at) * 1000)::float8 AS "byHandMs",
             (EXTRACT(EPOCH FROM paused_until - ${NOW2}) * 1000)::float8 AS "remainingMs",
             pause_reason AS reason
        FROM marketing_queue_control WHERE id = ${ROW}`;
    return row;
  }
  async run(operation) {
    try {
      return ok(await operation());
    } catch (error) {
      return err(this.errorMapper.map(error));
    }
  }
};
function toGate({ byHandMs, remainingMs, reason }) {
  if (byHandMs !== null) return { open: false, reason: "paused_by_hand", remainingMs: null };
  if (remainingMs === null || remainingMs <= 0) return { open: true };
  return { open: false, reason: reason ?? "unknown", remainingMs };
}

// src/infra/metrics/marketing-metrics.ts
var import_prom_client9 = require("prom-client");
var registry9 = getRegistry();
var collectMetricsMarketingSignupOutcome = registry9 ? new import_prom_client9.Counter({
  name: "marketing_signup_outcomes_total",
  help: "Marketing signups finished, by outcome and safe reason code",
  labelNames: ["outcome", "reason"],
  registers: [registry9]
}) : null;
var collectMetricsMarketingSignupRetry = registry9 ? new import_prom_client9.Counter({
  name: "marketing_signup_retries_total",
  help: "Marketing signup tries put back to wait, by safe reason code",
  labelNames: ["reason"],
  registers: [registry9]
}) : null;
var collectMetricsMarketingSignupEnqueue = registry9 ? new import_prom_client9.Counter({
  name: "marketing_signup_enqueue_total",
  help: "Rings to the marketing-signup queue, by result",
  labelNames: ["result"],
  registers: [registry9]
}) : null;
var collectMetricsMarketingQueuePause = registry9 ? new import_prom_client9.Counter({
  name: "marketing_queue_pauses_total",
  help: "Automatic pauses of the marketing signup queue, by safe reason code",
  labelNames: ["reason"],
  registers: [registry9]
}) : null;
var STATE_GAUGES = [
  {
    name: "marketing_signup_overdue_seconds",
    help: "Longest wait of a due marketing signup while the queue is open",
    show: (gauge, state) => {
      gauge.set(state.overdueSeconds);
    }
  },
  {
    name: "marketing_queue_paused_by_hand_seconds",
    help: "How long the marketing queue has been paused by hand",
    show: (gauge, state) => {
      gauge.set(state.pausedByHandSeconds);
    }
  },
  {
    name: "constant_contact_token_age_seconds",
    help: "Time since the Constant Contact tokens were last renewed (0 when sync is off)",
    show: (gauge, state) => {
      gauge.set(state.tokenAgeSeconds);
    }
  },
  {
    name: "marketing_queue_blocked",
    help: "1 while the marketing queue waits for an operator, by safe reason code",
    labelNames: ["reason"],
    show: (gauge, state) => {
      gauge.reset();
      if (state.blockedReason) gauge.set({ reason: state.blockedReason }, 1);
    }
  }
];
var STATE_LASTS_MS = 5 * 60 * 1e3;
function publishMarketingQueueState(read) {
  if (!registry9) return;
  let reading = null;
  let lastRead = null;
  const readAndKeep = async () => {
    const state = await read();
    if (state) lastRead = { state, at: Date.now() };
    return state;
  };
  const currentState = () => {
    if (lastRead && Date.now() - lastRead.at < STATE_LASTS_MS) return lastRead.state;
    reading ??= readAndKeep().finally(() => {
      reading = null;
    });
    return reading;
  };
  for (const { show, ...config } of STATE_GAUGES) {
    const gauge = new import_prom_client9.Gauge({
      ...config,
      registers: [registry9],
      async collect() {
        const state = await currentState();
        if (state) show(gauge, state);
      }
    });
  }
}

// src/modules/marketing/domain/existing-contact.ts
var SECOND = 1e3;
function settleExistingContact(contact, optedInAt) {
  if (!contact.found) return null;
  if (contact.permission === "unsubscribed") {
    return unsubscribedBefore(contact.optedOutAt, optedInAt) ? null : { status: "SUPERSEDED", reason: "unsubscribed_after_opt_in" };
  }
  return contact.onList ? { status: "SUCCEEDED", reason: "already_on_list" } : null;
}
function unsubscribedBefore(optedOutAt, optedInAt) {
  if (!optedOutAt) return false;
  return Math.floor(optedOutAt.getTime() / SECOND) < Math.floor(optedInAt.getTime() / SECOND);
}

// src/common/utils/email.ts
var import_zod5 = __toESM(require("zod"));
var MAX_LOCAL_PART = 64;
var MAX_ADDRESS = 254;
var emailSchema = import_zod5.default.email().superRefine((email, ctx) => {
  if (email.length > MAX_ADDRESS || email.indexOf("@") > MAX_LOCAL_PART) {
    ctx.addIssue({ code: "invalid_format", format: "email", input: email });
  }
}).transform((email) => email.toLowerCase());

// src/modules/marketing/domain/marketing-signup-eligibility.ts
var MARKETING_EMAIL_MAX = 50;
var MARKETING_NAME_MAX = 50;
function evaluateMarketingSignup(input) {
  if (input.marketingOptIn !== true) {
    return { eligible: false, reason: "no_opt_in" };
  }
  const email = normalizeEmail2(input.email);
  if (typeof email !== "string") {
    return { eligible: false, reason: email.reason };
  }
  const firstName = optionalName(input.name);
  const lastName = optionalName(input.lastName);
  return {
    eligible: true,
    candidate: { email, ...firstName && { firstName }, ...lastName && { lastName } }
  };
}
function normalizeEmail2(value) {
  if (typeof value !== "string") {
    return { reason: "invalid_email" };
  }
  const trimmed2 = value.trim().toLowerCase();
  const parsed = emailSchema.safeParse(trimmed2);
  if (!parsed.success) {
    return { reason: "invalid_email" };
  }
  return parsed.data.length > MARKETING_EMAIL_MAX ? { reason: "email_too_long" } : parsed.data;
}
function optionalName(value) {
  if (typeof value !== "string") {
    return void 0;
  }
  const trimmed2 = value.trim();
  return trimmed2.length > 0 && trimmed2.length <= MARKETING_NAME_MAX ? trimmed2 : void 0;
}

// src/modules/marketing/domain/signup-retry-policy.ts
var MAX_TRIES = 18;
var SECOND2 = 1e3;
var MINUTE = 60 * SECOND2;
var HOUR = 60 * MINUTE;
var FIRST_WAIT_MS = 30 * SECOND2;
var WAIT_GROWTH = 4;
var LONGEST_WAIT_MS = 6 * HOUR;
var JITTER = 0.2;
var ACCOUNT_PAUSE_MS = HOUR;
var DEFAULT_THROTTLE_PAUSE_MS = MINUTE;
var FAILURES_BEFORE_PAUSE = 5;
var LONGEST_OUTAGE_PAUSE_MS = 15 * MINUTE;
var ACCOUNT_REASONS = /* @__PURE__ */ new Set(["target_forbidden", "target_not_found", "target_mismatch"]);
var PUT_BACK_MS = /* @__PURE__ */ new Map([
  ["shutting_down", 0],
  ["refresh_in_progress", 5 * SECOND2],
  ["rate_limited_locally", 5 * SECOND2],
  ["gate_unavailable", 30 * SECOND2],
  ["token_store_unavailable", 30 * SECOND2]
]);
function plainWaitMs(tries) {
  return Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * WAIT_GROWTH ** (tries - 1));
}
function retryWaitMs(tries, random) {
  const factor = 1 - JITTER + random() * 2 * JITTER;
  return Math.min(LONGEST_WAIT_MS, Math.round(plainWaitMs(tries) * factor));
}
function crashWaitsMs() {
  return Array.from({ length: MAX_TRIES }, (_, index) => index === 0 ? 0 : plainWaitMs(index + 1));
}
function outagePauseMs(consecutiveFailures) {
  const beyond = consecutiveFailures - FAILURES_BEFORE_PAUSE;
  return beyond < 0 ? null : Math.min(LONGEST_OUTAGE_PAUSE_MS, MINUTE * 2 ** beyond);
}
function decideAfterFailure(error, context) {
  const pauseMs = pauseForEveryoneMs(error);
  if (pauseMs !== null) return { kind: "pause", reason: error.reason, pauseMs };
  const putBackMs = PUT_BACK_MS.get(error.reason);
  if (putBackMs !== void 0) return { kind: "put_back", reason: error.reason, delayMs: putBackMs };
  if (isInvalidRequest(error)) return { kind: "dead", reason: error.reason, outage: false };
  return context.tries >= MAX_TRIES ? { kind: "dead", reason: "tries_exhausted", outage: true } : { kind: "retry", reason: error.reason, delayMs: retryWaitMs(context.tries, context.random) };
}
function pauseForEveryoneMs(error) {
  if (error.pausesIntegration || ACCOUNT_REASONS.has(error.reason)) return ACCOUNT_PAUSE_MS;
  if (error.reason === "throttled" || error.reason === "quota_exceeded") {
    return error.retryAfterMs ?? DEFAULT_THROTTLE_PAUSE_MS;
  }
  return null;
}
function isInvalidRequest(error) {
  if (error.reason === "validation_rejected") return true;
  const status = error.httpStatus ?? 0;
  return error.reason === "unexpected_response" && status >= 400 && status < 500;
}

// src/modules/marketing/services/pause-marketing-queue.ts
var OUTAGE = "outage";
var SELF_HEALING = /* @__PURE__ */ new Set([OUTAGE, "throttled", "quota_exceeded"]);
function needsOperator(reason) {
  return !SELF_HEALING.has(reason);
}
async function pauseMarketingQueue(control, reason, pauseMs) {
  collectMetricsMarketingQueuePause?.inc({ reason });
  logger[needsOperator(reason) ? "error" : "warn"](
    { reason, pauseMs },
    "Fila de inscri\xE7\xF5es pausada (docs/constant-contact.md)"
  );
  const paused = await control.pauseFor(pauseMs, reason);
  if (isErr(paused)) captureError(paused.error, { reason });
}

// src/modules/marketing/services/sync-marketing-signup.service.ts
var MAX_TRY_MS = 9e4;
var CLOCK_MARGIN_MS = 1e3;
var SyncMarketingSignupUseCase = class {
  constructor(deps) {
    this.deps = deps;
  }
  deps;
  async execute(publicId) {
    const gate = await this.deps.control.gate();
    if (isErr(gate)) return this.storeError(publicId, gate.error);
    if (!gate.value.open) return this.comeBackAfterPause(publicId, gate.value.remainingMs);
    const claim = await this.deps.consents.claim(publicId, crashWaitsMs());
    if (isErr(claim)) return this.storeError(publicId, claim.error);
    if (claim.value.claimed) return this.process(claim.value.signup);
    if (claim.value.reason === "nothing_to_do") return { kind: "nothing_to_do" };
    const nextAttemptAt = new Date(claim.value.nextAttemptAt.getTime() + CLOCK_MARGIN_MS);
    await this.deps.ring({ publicId, nextAttemptAt });
    return { kind: "waiting" };
  }
  async process(signup) {
    const refused = refuseBeforeSending(signup, this.deps.listId);
    if (refused) return this.finish(signup, { status: "DEAD", reason: refused, httpStatus: null });
    const delivered = await this.deliver(signup, this.deps.now());
    if (isErr(delivered)) return this.fail(signup, delivered.error);
    await this.deps.control.recordSuccess();
    return this.finish(signup, delivered.value);
  }
  async deliver(signup, startedAt) {
    const listVerified = await this.request(startedAt, (token) => this.deps.preflight.verify(token));
    if (isErr(listVerified)) return listVerified;
    const contact = await this.request(
      startedAt,
      (token) => this.deps.api.findContact(token, signup.email, signup.listId)
    );
    if (isErr(contact)) return contact;
    const settled = settleExistingContact(contact.value, signup.consentedAt);
    return settled ? ok({ ...settled, httpStatus: null }) : this.signUp(signup, startedAt);
  }
  async signUp(signup, startedAt) {
    const signedUp = await this.request(startedAt, (token) => this.deps.api.signUp(token, signUpRequest(signup)));
    if (isErr(signedUp)) return signedUp;
    const { outcome, actionConflict } = signedUp.value;
    if (actionConflict) {
      logger.warn({ signupId: signup.publicId, outcome }, "Constant Contact: action diverge do status");
    }
    return ok({ status: "SUCCEEDED", reason: outcome, httpStatus: outcome === "created" ? 201 : 200 });
  }
  /** One request, unless time is up. */
  async request(startedAt, send) {
    if (this.deps.stopping()) return err(new ConstantContactError("shutting_down"));
    if (this.deps.now() - startedAt >= MAX_TRY_MS) return err(new ConstantContactError("timeout"));
    const token = await this.deps.tokens.getAccessToken();
    if (isErr(token)) return token;
    const sent = await send(token.value);
    return isTokenRefused(sent) ? this.repeatWithNewToken(token.value, send) : sent;
  }
  /** Once only: a second refusal is not about the token's age. */
  async repeatWithNewToken(refused, send) {
    this.deps.tokens.invalidate(refused);
    const renewed = await this.deps.tokens.getAccessToken();
    if (isErr(renewed)) return renewed;
    const sent = await send(renewed.value);
    return isTokenRefused(sent) ? err(new ConstantContactError("unauthorized", { httpStatus: 401 })) : sent;
  }
  async fail(signup, error) {
    const httpStatus = error.httpStatus ?? null;
    const decision = decideAfterFailure(error, { tries: signup.tries, random: this.deps.random });
    switch (decision.kind) {
      case "dead":
        return this.giveUp(signup, { ...decision, httpStatus });
      case "pause": {
        await pauseMarketingQueue(this.deps.control, decision.reason, decision.pauseMs);
        await this.putBack(signup, { ...decision, delayMs: decision.pauseMs, httpStatus, countsAsTry: false });
        return { kind: "paused", remainingMs: decision.pauseMs };
      }
      case "put_back":
        return this.putBack(signup, { ...decision, httpStatus, countsAsTry: false });
      case "retry":
        return this.retryLater(signup, { ...decision, httpStatus });
    }
  }
  async giveUp(signup, { reason, httpStatus, outage }) {
    await (outage ? this.countOutage() : this.deps.control.recordSuccess());
    return this.finish(signup, { status: "DEAD", reason, httpStatus });
  }
  async retryLater(signup, wait) {
    const outageMs = await this.countOutage();
    const waiting = await this.putBack(signup, { ...wait, countsAsTry: true });
    return outageMs === null ? waiting : { kind: "paused", remainingMs: outageMs };
  }
  /** Counts a provider failure across all workers; enough in a row and everybody rests. */
  async countOutage() {
    const failures = await this.deps.control.recordFailure();
    const pauseMs = isErr(failures) ? null : outagePauseMs(failures.value);
    if (pauseMs !== null) await pauseMarketingQueue(this.deps.control, OUTAGE, pauseMs);
    return pauseMs;
  }
  async putBack(signup, wait) {
    const { delayMs, reason, httpStatus, countsAsTry } = wait;
    const due = await this.deps.consents.release(signup, { delayMs, reason, httpStatus, countsAsTry });
    if (isErr(due)) return this.storeError(signup.publicId, due.error);
    if (!due.value) return { kind: "nothing_to_do" };
    collectMetricsMarketingSignupRetry?.inc({ reason });
    logger.info({ signupId: signup.publicId, reason, tries: signup.tries, delayMs }, "Inscri\xE7\xE3o volta a esperar");
    await this.deps.ring(due.value);
    return { kind: "waiting" };
  }
  async finish(signup, ending) {
    const saved = await this.deps.consents.finish(signup, ending);
    if (isErr(saved)) return this.storeError(signup.publicId, saved.error);
    if (!saved.value) return { kind: "nothing_to_do" };
    const { status, reason, httpStatus } = ending;
    const outcome = status.toLowerCase();
    collectMetricsMarketingSignupOutcome?.inc({ outcome, reason });
    logger.info(
      { signupId: signup.publicId, outcome, reason, tries: signup.tries, httpStatus },
      "Inscri\xE7\xE3o de marketing finalizada"
    );
    if (status === "DEAD") {
      captureError(new Error("Inscri\xE7\xE3o de marketing desistiu"), { signupId: signup.publicId, reason });
    }
    return { kind: "finished", status };
  }
  async comeBackAfterPause(publicId, remainingMs) {
    if (remainingMs !== null) {
      await this.deps.ring({ publicId, nextAttemptAt: new Date(this.deps.now() + remainingMs) });
    }
    return { kind: "paused", remainingMs };
  }
  storeError(publicId, error) {
    logger.error({ signupId: publicId, error }, "Falha ao ler/gravar inscri\xE7\xE3o de marketing");
    captureError(error, { signupId: publicId });
    return { kind: "store_error" };
  }
};
function isTokenRefused(result) {
  return isErr(result) && result.error.reason === "access_token_rejected";
}
function refuseBeforeSending(signup, listId) {
  if (signup.tries > MAX_TRIES) return "worker_crashed";
  if (signup.listId !== listId) return "list_changed";
  const decision = evaluateMarketingSignup({
    marketingOptIn: true,
    email: signup.email,
    name: signup.firstName,
    lastName: signup.lastName
  });
  return decision.eligible ? null : decision.reason;
}
function signUpRequest(signup) {
  return {
    email: signup.email,
    listId: signup.listId,
    ...signup.firstName && { firstName: signup.firstName },
    ...signup.lastName && { lastName: signup.lastName }
  };
}

// src/modules/marketing/services/read-marketing-queue-state.ts
async function readMarketingQueueState(stores) {
  const [gate, overdueMs, byHandMs, credential] = await Promise.all([
    stores.control.gate(),
    stores.consents.oldestDueMs(),
    stores.control.pausedByHandForMs(),
    stores.credentials.load(CTCT_CREDENTIAL_ID)
  ]);
  if (isErr(gate) || isErr(overdueMs) || isErr(byHandMs) || isErr(credential)) return null;
  return {
    overdueSeconds: gate.value.open ? overdueMs.value / 1e3 : 0,
    pausedByHandSeconds: byHandMs.value / 1e3,
    blockedReason: blockedReason(gate.value),
    tokenAgeSeconds: secondsSinceRenewal(credential.value)
  };
}
function secondsSinceRenewal(credential) {
  return credential?.renewedAt ? (Date.now() - credential.renewedAt.getTime()) / 1e3 : 0;
}
function blockedReason(gate) {
  if (gate.open || gate.remainingMs === null) return null;
  return needsOperator(gate.reason) ? gate.reason : null;
}

// src/modules/marketing/services/keep-marketing-queue-moving.service.ts
var MAX_QUEUED = 200;
var DAY = 24 * 60 * 60 * 1e3;
var KEEP_FINISHED_MS = { SUCCEEDED: DAY, SUPERSEDED: DAY, DEAD: 30 * DAY };
var ERASE_BATCH = 1e3;
var CREDENTIAL_PAUSES = new Set(PAUSING_REASONS);
async function ringDueSignups({ consents, control, queue }) {
  if (!unwrap(await control.gate()).open) return;
  const room = MAX_QUEUED - await queue.countWaiting();
  if (room <= 0) return;
  for (const signup of unwrap(await consents.findDue(room))) {
    if (!await queue.ring(signup)) return;
  }
}
async function eraseFinishedSignups(consents) {
  while (unwrap(await consents.eraseFinished(KEEP_FINISHED_MS, ERASE_BATCH)) === ERASE_BATCH) ;
}
var KeepMarketingQueueMoving = class {
  constructor(deps) {
    this.deps = deps;
  }
  deps;
  async sweep() {
    await this.renewTokens();
    await this.deps.queue.applyLimits();
    await this.ringDue();
  }
  ringDue() {
    return ringDueSignups(this.deps);
  }
  async renewTokens() {
    const gate = unwrap(await this.deps.control.gate());
    if (!gate.open && CREDENTIAL_PAUSES.has(gate.reason)) return;
    const renewed = await this.deps.tokens.renewAhead();
    if (!isErr(renewed)) return;
    const { reason, pausesIntegration } = renewed.error;
    if (pausesIntegration) {
      await pauseMarketingQueue(this.deps.control, reason, ACCOUNT_PAUSE_MS);
    } else {
      logger.warn({ reason }, "Renova\xE7\xE3o antecipada do token adiada; a pr\xF3xima varredura tenta de novo");
    }
  }
};
function unwrap(result) {
  if (isErr(result)) throw result.error;
  return result.value;
}

// src/modules/marketing/jobs/marketing-signup-queue.ts
var import_bullmq9 = require("bullmq");
var RING_TIMEOUT_MS = 2e3;
var ONE_SECOND = 1e3;
var queueInstance = null;
function marketingSignupJobId({ publicId, nextAttemptAt }) {
  return `${publicId}_${nextAttemptAt.getTime()}`;
}
function getMarketingSignupQueue() {
  if (!queueInstance) {
    const connection = getRedisForQueue();
    attachRedisLogger(connection, QUEUE.NAMES.MARKETING_SIGNUP);
    queueInstance = new import_bullmq9.Queue(QUEUE.NAMES.MARKETING_SIGNUP, {
      connection,
      // Failed jobs are removed too: BullMQ ignores an add whose id it still holds,
      // so a kept one would stop the sweep from ever ringing for that signup again.
      defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true }
    });
    queueInstance.on("error", (err2) => {
      logger.error({ err: err2 }, "Erro na fila marketing-signup");
    });
  }
  return queueInstance;
}
async function ringMarketingWorker(signup) {
  const delay = Math.max(0, signup.nextAttemptAt.getTime() - Date.now());
  try {
    await withTimeout2(
      getMarketingSignupQueue().add(
        QUEUE.JOBS.MARKETING_SIGNUP,
        { publicId: signup.publicId },
        { jobId: marketingSignupJobId(signup), delay }
      )
    );
    collectMetricsMarketingSignupEnqueue?.inc({ result: "enqueued" });
    return true;
  } catch (err2) {
    collectMetricsMarketingSignupEnqueue?.inc({ result: "failed" });
    logger.warn({ err: err2, signupId: signup.publicId }, "Falha ao avisar o worker de marketing; a varredura recupera");
    return false;
  }
}
async function applyMarketingQueueLimits() {
  const queue = getMarketingSignupQueue();
  await queue.setGlobalConcurrency(env.MARKETING_SIGNUP_GLOBAL_CONCURRENCY);
  await queue.setGlobalRateLimit(env.MARKETING_SIGNUP_MAX_PER_SECOND, ONE_SECOND);
}
async function holdMarketingQueue(ms5) {
  await getMarketingSignupQueue().rateLimit(Math.ceil(ms5));
}
async function countWaitingMarketingJobs() {
  return getMarketingSignupQueue().getWaitingCount();
}
async function closeMarketingSignupQueue() {
  if (queueInstance) {
    const queue = queueInstance;
    queueInstance = null;
    await queue.close();
  }
}
async function withTimeout2(operation) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error("marketing-signup ring timed out"));
    }, RING_TIMEOUT_MS);
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// src/modules/marketing/factories/make-marketing-signup-runtime.ts
var TOKEN_TIMEOUT_MS = 1e4;
var API_TIMEOUT_MS = 8e3;
var REFRESH_LOCK_KEY = "lock:ctct-token-refresh";
var REFRESH_LOCK_TTL_MS = 3e4;
function makeMarketingSignupRuntime(resolution = resolveConstantContactConfig(env)) {
  const consents = new PrismaMarketingConsentRepository(new DatabaseContext());
  const base = { resolution, eraseFinished: () => eraseFinishedSignups(consents) };
  return resolution.state === "enabled" ? { ...base, ...enabled(resolution.config, consents) } : { ...base, ...disabled(resolution.state === "misconfigured" ? "misconfigured" : null) };
}
var SHARED_QUEUE = {
  applyLimits: applyMarketingQueueLimits,
  countWaiting: countWaitingMarketingJobs,
  ring: ringMarketingWorker
};
function enabled(config, consents) {
  const provider = makeConstantContactProvider(config);
  const control = new PrismaMarketingQueueControlRepository(prisma);
  let stopping = false;
  return {
    useCase: new SyncMarketingSignupUseCase({
      listId: config.listId,
      consents,
      control,
      ...provider,
      ring: ringMarketingWorker,
      stopping: () => stopping,
      now: Date.now,
      random: Math.random
    }),
    queue: new KeepMarketingQueueMoving({
      consents,
      control,
      tokens: provider.tokens,
      queue: SHARED_QUEUE
    }),
    readState: () => readMarketingQueueState({ consents, control, credentials: makeCredentialRepository() }),
    stop: () => {
      stopping = true;
    }
  };
}
function disabled(blockedReason2) {
  return {
    useCase: { execute: () => Promise.resolve({ kind: "disabled" }) },
    queue: { sweep: () => Promise.resolve(), ringDue: () => Promise.resolve() },
    readState: () => Promise.resolve({ overdueSeconds: 0, pausedByHandSeconds: 0, blockedReason: blockedReason2, tokenAgeSeconds: 0 }),
    stop: () => void 0
  };
}
function makeCredentialRepository() {
  return new PrismaConstantContactCredentialRepository(prisma);
}
function makeConstantContactProvider(config) {
  const redis = getRedisCache();
  const admission = new ConstantContactAdmission(
    redis,
    () => RedisRateLimiter.getInstance(redis).tryConsume("constantContactApi" /* CONSTANT_CONTACT_API */)
  );
  const api = new ConstantContactApiClient(
    createHttpClient({ timeout: API_TIMEOUT_MS, ...CTCT_HTTP_DEFAULTS }),
    admission,
    Date.now,
    env.CTCT_API_BASE_URL ?? CTCT_API_BASE
  );
  const oauth = new ConstantContactOAuthClient(
    createHttpClient({ timeout: TOKEN_TIMEOUT_MS, ...CTCT_HTTP_DEFAULTS }),
    config,
    Date.now,
    env.CTCT_AUTH_TOKEN_URL ?? CTCT_TOKEN_URL
  );
  const tokens = new ConstantContactTokenManager({
    oauth,
    store: new EncryptedTokenStore(makeCredentialRepository(), config.encryptionKey),
    lock: {
      acquire: () => DistributedLock.acquire(REFRESH_LOCK_KEY, REFRESH_LOCK_TTL_MS),
      release: (token) => DistributedLock.release(REFRESH_LOCK_KEY, token)
    },
    seed: config.refreshTokenSeed
  });
  return { tokens, api, preflight: new ConstantContactListPreflight(api, config.listId) };
}

// src/modules/marketing/jobs/marketing-signup-worker.ts
var import_bullmq10 = require("bullmq");
function createMarketingSignupJobProcessor({ useCase, hold }) {
  return async (job) => {
    const outcome = await useCase.execute(job.data.publicId);
    logger.debug({ jobId: job.id, signupId: job.data.publicId, outcome }, "Job marketing-signup conclu\xEDdo");
    if (outcome.kind === "paused" && outcome.remainingMs !== null) await hold(outcome.remainingMs);
    if (outcome.kind === "store_error") throw new Error("marketing signup store unavailable");
  };
}
function startMarketingSignupWorker(deps) {
  const connection = createWorkerConnection();
  attachRedisLogger(connection, "MarketingSignupWorker");
  const worker2 = new import_bullmq10.Worker(
    QUEUE.NAMES.MARKETING_SIGNUP,
    createMarketingSignupJobProcessor(deps),
    {
      connection,
      // The limit that matters is the queue's, shared by all workers; this only lets one worker reach it.
      concurrency: env.MARKETING_SIGNUP_GLOBAL_CONCURRENCY,
      lockDuration: WORKER_CONSTANTS.MARKETING_SIGNUP.LOCK_DURATION_MS,
      stalledInterval: WORKER_CONSTANTS.MARKETING_SIGNUP.STALLED_INTERVAL_MS
    }
  );
  logWorkerErrors(worker2, "MarketingSignupWorker");
  refillWhenDrained(worker2, deps.refill);
  return worker2;
}
function refillWhenDrained(worker2, refill) {
  let lastJobFailed = false;
  worker2.on("completed", () => {
    lastJobFailed = false;
  });
  worker2.on("failed", () => {
    lastJobFailed = true;
  });
  worker2.on("drained", () => {
    if (lastJobFailed) return;
    refill().catch((err2) => {
      logger.warn({ err: err2 }, "Falha ao reabastecer a fila de marketing; a varredura recupera");
    });
  });
}

// src/worker.ts
initSentry();
var worker = null;
var outboxDispatchWorker = null;
var outboxRecoveryWorker = null;
var maintenanceWorker = null;
var marketingSignupWorker = null;
var marketing = null;
async function startMaintenance(outboxRepository, outboxProcessor, runtime) {
  maintenanceWorker = startMaintenanceWorker(makeMaintenanceDeps(outboxRepository, outboxProcessor, runtime));
  outboxRecoveryWorker = startOutboxRecoveryWorker(outboxRepository, outboxProcessor);
  registerQueue(QUEUE.NAMES.MAINTENANCE, getMaintenanceQueue());
  registerQueue(QUEUE.NAMES.OUTBOX_RECOVERY, getOutboxRecoveryQueue());
  await startMaintenanceScheduler();
  await startOutboxRecoveryScheduler();
  restoreOnReconnect(getRedisForQueue(), async () => {
    await applyMarketingQueueLimits();
    await startMaintenanceScheduler();
    await startOutboxRecoveryScheduler();
  });
}
async function startMarketingSignup() {
  const runtime = makeMarketingSignupRuntime();
  marketing = runtime;
  reportConstantContactConfig(runtime.resolution, logger);
  await applyMarketingQueueLimits();
  marketingSignupWorker = startMarketingSignupWorker({
    useCase: runtime.useCase,
    hold: holdMarketingQueue,
    refill: () => runtime.queue.ringDue()
  });
  registerQueue(QUEUE.NAMES.MARKETING_SIGNUP, getMarketingSignupQueue());
  publishMarketingQueueState(() => runtime.readState());
  return runtime;
}
async function bootstrap() {
  try {
    logger.info("Inicializando servi\xE7os de background...");
    const dbContext = new DatabaseContext();
    const outboxDomainErrorMapper = new PrismaErrorMapper(outboxDomainPrismaErrorMapping);
    const outboxInfraErrorMapper = new PrismaErrorMapper(outboxInfraPrismaErrorMapping);
    const outboxRepository = new PrismaOutboxRepository(dbContext, outboxDomainErrorMapper, outboxInfraErrorMapper);
    worker = startMailWorker(outboxRepository);
    logger.info("Mail worker iniciado");
    registerQueue(QUEUE.NAMES.MAIL, getMailQueue());
    const outboxProcessor = new OutboxProcessor(outboxRepository, makeOutboxDispatchStrategyRegistry());
    outboxDispatchWorker = startOutboxDispatchWorker(outboxProcessor);
    logger.info("Outbox dispatch worker iniciado");
    registerQueue(QUEUE.NAMES.OUTBOX_DISPATCH, getOutboxDispatchQueue());
    await startMaintenance(outboxRepository, outboxProcessor, await startMarketingSignup());
    try {
      await startMetricsServer({ port: env.METRICS_WORKER_PORT });
    } catch (metricsErr) {
      logger.error(
        { err: metricsErr },
        "Falha ao iniciar o servidor de m\xE9tricas do worker; o worker continuar\xE1 sem m\xE9tricas"
      );
      captureError(metricsErr);
    }
  } catch (error) {
    await crashShutdown(error);
  }
}
async function cleanup() {
  marketing?.stop();
  const tasks = [
    async () => {
      if (outboxRecoveryWorker) {
        await outboxRecoveryWorker.close();
        logger.info("Outbox recovery worker finalizado");
      }
    },
    async () => {
      unregisterQueue(QUEUE.NAMES.OUTBOX_RECOVERY);
      await closeOutboxRecoveryQueue();
      logger.info("OutboxRecoveryQueue finalizada");
    },
    async () => {
      if (outboxDispatchWorker) {
        await outboxDispatchWorker.close();
        logger.info("Outbox dispatch worker finalizado");
      }
    },
    async () => {
      unregisterQueue(QUEUE.NAMES.OUTBOX_DISPATCH);
      await closeOutboxDispatchQueue();
      logger.info("OutboxDispatchQueue finalizada");
    },
    async () => {
      if (marketingSignupWorker) {
        await marketingSignupWorker.close();
        logger.info("Marketing signup worker finalizado");
      }
    },
    async () => {
      unregisterQueue(QUEUE.NAMES.MARKETING_SIGNUP);
      await closeMarketingSignupQueue();
      logger.info("MarketingSignupQueue finalizada");
    },
    async () => {
      if (worker) {
        await worker.close();
        logger.info("Worker finalizado");
      }
    },
    async () => {
      if (maintenanceWorker) {
        await maintenanceWorker.close();
        logger.info("Worker de manuten\xE7\xE3o finalizado");
      }
    },
    async () => {
      unregisterQueue(QUEUE.NAMES.MAIL);
      await getMailQueue().close();
      logger.info("MailQueue finalizada");
    },
    async () => {
      unregisterQueue(QUEUE.NAMES.MAINTENANCE);
      await getMaintenanceQueue().close();
      logger.info("MaintenanceQueue finalizada");
    },
    stopMetricsServer,
    async () => {
      await closeAllRedisConnections();
      logger.info("Conex\xF5es Redis finalizadas");
    }
  ];
  for (const task of tasks) {
    try {
      await task();
    } catch (err2) {
      logger.error(err2, "Erro durante o encerramento do worker");
    }
  }
}
(0, import_close_with_grace.default)(
  {
    delay: 15e3,
    onTimeout: () => {
      logger.fatal("O tempo limite de limpeza para encerramento expirou ap\xF3s 15s. For\xE7ando a sa\xEDda.");
    }
  },
  async ({ signal, err: err2 }) => {
    if (err2) {
      try {
        await cleanup();
        logger.info("Limpeza de encerramento por travamento conclu\xEDda com sucesso.");
      } catch (cleanupError) {
        logger.error({ err: cleanupError }, "Ocorreu um erro durante a limpeza de encerramento por travamento");
      }
      await crashShutdown(err2);
    } else {
      logger.info({ signal }, `Recebido sinal ${signal ?? "desconhecido"}. Iniciando graceful shutdown do worker...`);
      await cleanup();
      logger.info("Worker encerrado graciosamente.");
    }
  }
);
void bootstrap();
