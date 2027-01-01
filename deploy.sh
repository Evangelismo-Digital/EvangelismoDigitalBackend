#!/usr/bin/env bash
# Publishes the current main branch on this host. Stops at the first problem, before
# touching what is running whenever possible, and only reports success once the API and
# the worker answer their health checks.
set -euo pipefail

COMPOSE=(docker compose -f docker-compose.prod.yml)
HEALTHY_WITHIN_SECONDS=180

fail() {
  echo "❌ $*" >&2
  exit 1
}

# ---------------------------------------------------------------------------
# Settings. The application checks the format of each value when it starts; here
# we catch, before stopping anything, what would only be noticed later.
# ---------------------------------------------------------------------------
load_settings() {
  [ -f .env ] || fail 'Arquivo .env não encontrado nesta pasta.'
  set -a
  # shellcheck source=/dev/null
  source .env
  set +a
}

check_settings() {
  local required=(
    POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB DATABASE_URL REDIS_PASSWORD
    JWT_SECRET COOKIE_SECRET ANALYTICS_PROXY_SECRET FRONTEND_URL ADMIN_EMAIL
    BREVO_API_KEY BREVO_SENDER_EMAIL CLOUDFLARE_EMAIL_NOTIFY_SECRET
  )
  local missing=() example=() name
  for name in "${required[@]}"; do
    if [ -z "${!name:-}" ]; then
      missing+=("$name")
    elif [[ "${!name}" == replace-with-* ]]; then
      example+=("$name")
    fi
  done
  [ ${#missing[@]} -eq 0 ] || fail "Faltam no .env: ${missing[*]}"
  [[ "${BREVO_WEBHOOK_SECRET:-}" != replace-with-* ]] || example+=(BREVO_WEBHOOK_SECRET)
  [ ${#example[@]} -eq 0 ] || fail "Ainda com o valor público do .env.example: ${example[*]}"

  # Every password-reset link starts with it.
  [[ "$FRONTEND_URL" != *localhost* && "$FRONTEND_URL" != *127.0.0.1* ]] ||
    fail "FRONTEND_URL aponta para esta máquina ($FRONTEND_URL): os links de redefinição de senha não abririam."
  # The health check of the worker is answered by its metrics server.
  [ "${METRICS_ENABLED:-true}" = true ] ||
    fail 'METRICS_ENABLED precisa ser true: sem ele o worker nunca fica saudável.'

  [ -n "${BREVO_WEBHOOK_SECRET:-}" ] ||
    echo '⚠️  BREVO_WEBHOOK_SECRET vazio: os avisos da Brevo sobre endereços inválidos serão recusados.'
}

main() {
  echo '🔐 Checking settings...'
  load_settings
  check_settings

  echo '📦 Pulling latest code...'
  git pull origin main

  echo '🐳 Building Docker images...'
  "${COMPOSE[@]}" build

  echo '🗄️  Starting database and redis...'
  "${COMPOSE[@]}" up -d --wait db redis

  # `run` hands over the exit code, so a failed migration stops the deploy here.
  echo '🧬 Running Prisma migrator...'
  "${COMPOSE[@]}" run --rm migrator

  echo '🌱 Running idempotent production database seeder...'
  "${COMPOSE[@]}" run --rm seeder

  echo "⚙️  Starting application services (up to ${HEALTHY_WITHIN_SECONDS}s to become healthy)..."
  if ! "${COMPOSE[@]}" up -d --wait --wait-timeout "$HEALTHY_WITHIN_SECONDS" fastify-backend fastify-worker; then
    "${COMPOSE[@]}" ps
    "${COMPOSE[@]}" logs --tail 50 fastify-backend fastify-worker
    fail 'A API ou o worker não ficou saudável. Veja os logs acima.'
  fi

  echo '🧹 Cleaning unused images...'
  docker image prune -f

  "${COMPOSE[@]}" ps
  echo '✅ Deployment finished successfully!'
}

# In a function, read whole before it runs: `git pull` may replace this very file.
main "$@"
exit
