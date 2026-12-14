/**
 * OpenAPI security requirement for routes behind verifyJwt: documents the bearer
 * token and lets Schemathesis' `ignored_auth` check prove the route refuses
 * requests without one.
 */
export const BEARER_AUTH = [{ bearerAuth: [] }]
