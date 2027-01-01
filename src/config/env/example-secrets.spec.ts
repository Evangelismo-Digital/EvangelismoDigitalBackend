import { readFileSync } from 'node:fs'
import { parse } from 'dotenv'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { refuseExampleSecretsInProduction } from './example-secrets'

const schema = z.looseObject({ NODE_ENV: z.string() }).superRefine(refuseExampleSecretsInProduction)
// eslint-disable-next-line n/no-sync
const example = parse(readFileSync('.env.example'))

function refused(env: Record<string, string | undefined>): PropertyKey[] {
  const result = schema.safeParse(env)
  return result.success ? [] : result.error.issues.map(({ path }) => path[0])
}

describe('starting with the values of .env.example', () => {
  it('is refused in production, naming every secret to change', () => {
    expect(refused({ ...example, NODE_ENV: 'production' })).toEqual([
      'JWT_SECRET',
      'COOKIE_SECRET',
      'ANALYTICS_PROXY_SECRET',
      'BREVO_API_KEY',
      'BREVO_WEBHOOK_SECRET',
      'CLOUDFLARE_EMAIL_NOTIFY_SECRET',
      'GRAFANA_ADMIN_PASSWORD',
      'REDIS_PASSWORD',
    ])
  })

  it.each(['development', 'test'])('is fine in %s', (NODE_ENV) => {
    expect(refused({ ...example, NODE_ENV })).toEqual([])
  })

  it('is fine in production with secrets of its own, and with the optional ones missing', () => {
    const own = 'c1f0b7a4e9d24a6f8b3c5d7e9f1a2b4c6d8e0f1a2b3c4d5e6f7a8b9c0d1e2f3a'

    expect(refused({ NODE_ENV: 'production', JWT_SECRET: own, COOKIE_SECRET: `my-replace-with-${own}` })).toEqual([])
  })
})
