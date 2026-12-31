import { defineConfig } from 'vitest/config'
import tsconfigPaths from 'vite-tsconfig-paths'

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: 'node',
    include: ['scripts/churches-etl/**/*.live.spec.ts'],
    testTimeout: 30_000,
  },
})
