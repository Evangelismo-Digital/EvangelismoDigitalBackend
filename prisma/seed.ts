import 'dotenv/config'
import { runDatabaseSeed } from '../src/modules/churches/seed/seed-runner'

async function main(): Promise<void> {
  try {
    const summary = await runDatabaseSeed({ env: process.env, baseDir: __dirname })
    process.stdout.write(
      `${JSON.stringify({ timestamp: new Date().toISOString(), level: 'info', event: 'db.seed.completed', ...summary })}\n`,
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(
      `${JSON.stringify({ timestamp: new Date().toISOString(), level: 'error', event: 'db.seed.failed', error: message })}\n`,
    )
    process.exitCode = 1
  }
}

void main()
