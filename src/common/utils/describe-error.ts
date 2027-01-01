/** For a log line: the error and what caused it, which the log format would otherwise leave out. */
export function describeError(error: unknown): { err: unknown; cause: unknown } {
  return { err: error, cause: error instanceof Error ? error.cause : undefined }
}
