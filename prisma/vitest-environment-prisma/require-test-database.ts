/** The suites truncate tables: they refuse to run against anything but a `*_test` database. */
export function requireTestDatabase(databaseUrl: string | undefined): { url: URL; name: string } {
  if (!databaseUrl) throw new Error('DATABASE_URL is not set for the test suites (see .env.test).')

  const url = new URL(databaseUrl)
  const name = url.pathname.slice(1)
  if (!name.endsWith('_test')) {
    throw new Error(
      `The test suites erase data and refuse to use the database "${name}": its name must end in "_test".`,
    )
  }

  return { url, name }
}
