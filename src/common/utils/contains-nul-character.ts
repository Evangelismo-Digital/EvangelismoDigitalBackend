const NUL = '\u0000'

/**
 * Whether a parsed request value carries a NUL character anywhere — in a
 * string, a nested value or an object key (arrays are objects: their entries
 * are walked the same way). Postgres text cannot store NUL, so
 * such input reached the database and failed there as a 500.
 */
export function containsNulCharacter(value: unknown): boolean {
  if (typeof value === 'string') return value.includes(NUL)
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).some(([key, entry]) => key.includes(NUL) || containsNulCharacter(entry))
  }
  return false
}
