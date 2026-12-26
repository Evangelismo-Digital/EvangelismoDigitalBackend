import 'dotenv/config'
import type { Environment } from 'vitest/environments'
import { requireTestDatabase } from './require-test-database.ts'

export default <Environment>{
  name: 'prisma-docker',
  viteEnvironment: 'ssr',
  setup() {
    // Same precedence as src/infra/database/prisma/helpers/configuration.ts.
    requireTestDatabase(process.env.DATABASE_URL_LOCAL || process.env.DATABASE_URL)

    // Nothing to undo: each test file runs in its own process, which ends with its connections.
    return { teardown: () => undefined }
  },
}
