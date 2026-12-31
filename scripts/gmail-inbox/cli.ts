import { GwsGmailAdapter } from './gws-adapter.ts'
import { syncMailbox } from './sync-mailbox.ts'

function readFlagValue(argv: readonly string[], prefix: string): string | undefined {
  const match = argv.find((arg) => arg.startsWith(prefix))
  return match ? match.slice(prefix.length).trim() : undefined
}

async function main() {
  const argv = process.argv.slice(2)
  const apply = argv.includes('--apply')
  const applyRetroactive = argv.includes('--retroactive') || argv.includes('--retroactive-archive')
  const archiveRetroactive = argv.includes('--retroactive-archive')
  const configDir = readFlagValue(argv, '--config-dir=')

  const adapter = new GwsGmailAdapter({ configDir })
  const email = await adapter.getProfileEmail()
  const report = await syncMailbox(adapter, {
    dryRun: !apply,
    applyRetroactive,
    archiveRetroactive,
  })

  console.log(JSON.stringify({ account: email, ...report }, null, 2))
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
