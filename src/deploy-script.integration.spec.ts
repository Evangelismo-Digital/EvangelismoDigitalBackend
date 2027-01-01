/**
 * Integration — `deploy.sh` run for real, with `docker` and `git` replaced by a script that
 * only writes down how it was called (and fails when told to). Nothing is deployed.
 */
import { execFile } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SECRET = 'a-value-of-its-own'.repeat(4)
const GOOD = {
  POSTGRES_USER: 'app',
  POSTGRES_PASSWORD: SECRET,
  POSTGRES_DB: 'app',
  DATABASE_URL: 'postgresql://app@db:5432/app',
  REDIS_PASSWORD: SECRET,
  JWT_SECRET: SECRET,
  COOKIE_SECRET: SECRET,
  ANALYTICS_PROXY_SECRET: SECRET,
  FRONTEND_URL: 'https://example.com',
  ADMIN_EMAIL: 'admin@example.com',
  BREVO_API_KEY: SECRET,
  BREVO_SENDER_EMAIL: 'equipe@example.com',
  BREVO_WEBHOOK_SECRET: SECRET,
  CLOUDFLARE_EMAIL_NOTIFY_SECRET: SECRET,
}

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'deploy-'))
  const fake = '#!/bin/sh\necho "$(basename "$0") $*" >> calls\ncase "$*" in *"$FAIL_ON"*) exit 1;; esac\n'
  for (const command of ['docker', 'git']) {
    await writeFile(path.join(dir, command), fake)
    await chmod(path.join(dir, command), 0o755)
  }
})
afterEach(async () => {
  await rm(dir, { recursive: true })
})

async function deploy(settings: Record<string, string>, failOn = 'nothing at all') {
  const lines = Object.entries(settings).map(([name, value]) => `${name}='${value}'`)
  await writeFile(path.join(dir, '.env'), lines.join('\n'))

  const { code, output } = await new Promise<{ code: unknown; output: string }>((resolve) => {
    execFile(
      'bash',
      [path.resolve('deploy.sh')],
      { cwd: dir, env: { PATH: `${dir}:${process.env.PATH}`, FAIL_ON: failOn } },
      (error, stdout, stderr) => {
        resolve({ code: error?.code ?? 0, output: stdout + stderr })
      },
    )
  })
  const calls = await readFile(path.join(dir, 'calls'), 'utf8').catch(() => '')
  return { code, output, calls: calls.split('\n').filter(Boolean) }
}

const SUCCESS = 'Deployment finished successfully'

describe('deploy.sh', () => {
  it('migrates, seeds, waits for the API and the worker to be healthy, and only then reports success', async () => {
    const { code, output, calls } = await deploy(GOOD)

    expect(code).toBe(0)
    expect(output).toContain(SUCCESS)
    const steps = calls.map((call) => call.replace('docker compose -f docker-compose.prod.yml ', ''))
    expect(steps).toEqual([
      'git pull origin main',
      'build',
      'up -d --wait db redis',
      'run --rm migrator',
      'run --rm seeder',
      'up -d --wait --wait-timeout 180 fastify-backend fastify-worker',
      'docker image prune -f',
      'ps',
    ])
  })

  it.each(['pull', 'build', 'migrator', 'seeder', 'fastify-worker'])('fails when "%s" fails', async (step) => {
    const { code, output, calls } = await deploy(GOOD, step)

    expect(code).toBe(1)
    expect(output).not.toContain(SUCCESS)
    expect(calls.some((call) => call.includes('image prune'))).toBe(false)
  })

  it('shows the logs of what did not become healthy', async () => {
    const { calls } = await deploy(GOOD, '--wait-timeout')

    expect(calls.at(-1)).toContain('logs --tail 50 fastify-backend fastify-worker')
  })

  it.each<[string, Record<string, string>, string]>([
    ['a missing secret', { JWT_SECRET: '', BREVO_API_KEY: '' }, 'Faltam no .env: JWT_SECRET BREVO_API_KEY'],
    ['an example value', { COOKIE_SECRET: 'replace-with-a-random-string' }, 'COOKIE_SECRET'],
    ['the example webhook secret', { BREVO_WEBHOOK_SECRET: 'replace-with-a-random-string' }, 'BREVO_WEBHOOK_SECRET'],
    ['reset links to this machine', { FRONTEND_URL: 'http://localhost:5173' }, 'FRONTEND_URL'],
    ['the metrics turned off', { METRICS_ENABLED: 'false' }, 'METRICS_ENABLED'],
  ])('stops at %s before touching anything', async (_what, change, message) => {
    const { code, output, calls } = await deploy({ ...GOOD, ...change })

    expect(code).toBe(1)
    expect(output).toContain(message)
    expect(output).not.toContain(SECRET)
    expect(calls).toEqual([])
  })

  it('only warns about the webhook secret: e-mails go out without it', async () => {
    const { code, output } = await deploy({ ...GOOD, BREVO_WEBHOOK_SECRET: '' })

    expect(code).toBe(0)
    expect(output).toContain('BREVO_WEBHOOK_SECRET')
  })
})
