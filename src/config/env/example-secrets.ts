import type { z } from 'zod'

/** Every secret whose value in `.env.example` is only a reminder to generate a real one. */
const SECRETS = [
  'JWT_SECRET',
  'COOKIE_SECRET',
  'ANALYTICS_PROXY_SECRET',
  'BREVO_API_KEY',
  'BREVO_WEBHOOK_SECRET',
  'CLOUDFLARE_EMAIL_NOTIFY_SECRET',
  'GRAFANA_ADMIN_PASSWORD',
  'REDIS_PASSWORD',
] as const

type Secrets = { NODE_ENV: string } & Partial<Record<(typeof SECRETS)[number], string>>

/** The words the example uses, and the one example that looked like a real password. */
const EXAMPLE = /^replace-with-|^changeme|^ZP8xM6H4R5A0dJQ7L2WcN3E9yFVkBG$/i

/**
 * `.env.example` is public, and its placeholders are long enough to pass the length checks:
 * a production started with one would accept a session signed by anyone who read it.
 */
export function refuseExampleSecretsInProduction(env: Secrets, ctx: z.RefinementCtx): void {
  if (env.NODE_ENV !== 'production') return

  for (const name of SECRETS) {
    if (EXAMPLE.test(env[name] ?? '')) {
      ctx.addIssue({ code: 'custom', path: [name], message: `${name} still has the public value of .env.example` })
    }
  }
}
