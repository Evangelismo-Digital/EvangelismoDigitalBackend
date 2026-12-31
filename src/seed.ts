import 'dotenv/config'
import { runDatabaseSeed } from '@modules/churches/seed/seed-runner'

function writeLog(stream: NodeJS.WriteStream, payload: Record<string, unknown>): void {
  stream.write(`${JSON.stringify({ timestamp: new Date().toISOString(), ...payload })}\n`)
}

async function main(): Promise<void> {
  try {
    const summary = await runDatabaseSeed({ env: process.env, baseDir: __dirname })
    writeLog(process.stdout, { level: 'info', event: 'db.seed.completed', ...summary })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    writeLog(process.stderr, { level: 'error', event: 'db.seed.failed', error: message })
    process.exitCode = 1
  }
}

void main()
