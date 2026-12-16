/**
 * Whether to serve the API reference (/docs) and its OpenAPI document. They list
 * every route, admin ones included; access control never depends on hiding
 * them, but production has no reader that needs them, so it is off there unless
 * API_DOCS_ENABLED says otherwise. The pentest stack relies on them.
 */
export function shouldServeApiDocs({ nodeEnv, flag }: { nodeEnv: string; flag?: 'true' | 'false' }): boolean {
  if (flag !== undefined) return flag === 'true'
  return nodeEnv !== 'production'
}
