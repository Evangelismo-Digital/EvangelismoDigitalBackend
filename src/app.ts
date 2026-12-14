import fastify from 'fastify'
import { env } from '@config/env/index'
import { parseTrustProxy } from '@config/env/trust-proxy'
import { shouldServeApiDocs } from '@config/env/api-docs'
import { appModule } from './app.module'
import { logger } from '@infra/logger'
import { v7 as uuidv7 } from 'uuid'
import z from 'zod'
import fastifyJwt from '@fastify/jwt'
import fastifyCors from '@fastify/cors'
import fastifyCookie from '@fastify/cookie'
import { RedisRateLimiter } from '@infra/rate-limiter/redis-rate-limiter'
import { asyncContext } from '@common/plugins/async-context.plugin'
import { closeAllRedisConnections } from '@infra/redis/clients/clients'
import { httpRateLimit } from '@common/plugins/rate-limit.plugin'
import { errorHandler } from '@common/filters/error-handler.filter'
import { requestLifecycle } from '@common/plugins/request-lifecycle.plugin'
import { requestDeadline } from '@common/plugins/deadline.plugin'
import { rejectNulCharacters } from '@common/plugins/reject-nul-characters.plugin'
import { cookieSigningSecrets } from '@common/plugins/cookies/cookie-secrets'
import metricsPlugin from 'fastify-metrics'
import promClient from 'prom-client'
import { getRegistry } from '@infra/metrics'
import { jsonSchemaTransform, ZodTypeProvider } from 'fastify-type-provider-zod'
import fastifySwagger from '@fastify/swagger'
import scalarApiReference from '@scalar/fastify-api-reference'

z.config(z.locales.pt())

export const app = fastify({
  logger: false,
  trustProxy: parseTrustProxy(env.TRUST_PROXY),
  routerOptions: {
    ignoreTrailingSlash: true,
  },
  genReqId: () => uuidv7(),
}).withTypeProvider<ZodTypeProvider>()

/**
 * Zod schemas become OpenAPI through the Zod transform. /health is registered by
 * @fastify/under-pressure with a plain JSON schema, which that transform rejects
 * (the whole document then answered 500); it is valid OpenAPI as it stands.
 */
const openApiTransform: typeof jsonSchemaTransform = (document) =>
  document.url === '/health' ? { schema: document.schema, url: document.url } : jsonSchemaTransform(document)

const serveApiDocs = shouldServeApiDocs({ nodeEnv: env.NODE_ENV, flag: env.API_DOCS_ENABLED })

// 0. OpenAPI collector — first, so it sees every route (/health included).
if (serveApiDocs) {
  app.register(fastifySwagger, {
    openapi: {
      openapi: '3.0.0',
      info: {
        title: 'Evangelismo Digital API',
        version: '1.0.0',
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
          },
        },
      },
    },
    transform: openApiTransform,
  })
}

// 1. AsyncContext — wraps every request in ALS with requestId from genReqId
app.register(asyncContext)

// 1.5 HTTP metrics — per-route request duration histogram into the shared
// metrics registry (served by the dedicated metrics-server, not this port).
// Skipped entirely when METRICS_ENABLED=false (getRegistry() returns null).
const metricsRegistry = getRegistry()
if (metricsRegistry) {
  app.register(metricsPlugin, {
    promClient,
    endpoint: null,
    defaultMetrics: { enabled: false },
    routeMetrics: {
      enabled: { histogram: true, summary: false },
      overrides: {
        histogram: { registers: [metricsRegistry] },
      },
    },
  })
}

// 2. CORS — short-circuits OPTIONS before auth/lifecycle / rate limit
app.register(fastifyCors, {
  origin: env.FRONTEND_URL,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['Authorization'],
  maxAge: 3600,
})

// 3. Rate limiting — drops abusive traffic before any crypto/cookie work
app.register(httpRateLimit)

// Security headers — strict CSP for JSON APIs
import fastifyHelmet from '@fastify/helmet'
app.register(fastifyHelmet, {
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'none'"],
      frameAncestors: ["'none'"],
    },
  },
})

// Load shedding and health checks
import { healthModule } from '@modules/health/health.module'
app.register(healthModule)

// Cookies parser & signer. The secret is an array so a key can be rotated
// without invalidating cookies already issued — see cookie-secrets.ts.
app.register(fastifyCookie, {
  secret: cookieSigningSecrets(env.COOKIE_SECRET, env.COOKIE_SECRET_PREVIOUS),
})

// Analytics identity is deliberately NOT registered here. It is encapsulated
// inside `analyticsRoutes`, so cookie reading applies only to /analytics/*.
// Registered globally, it answered every route — including /health — with
// Set-Cookie, which made health responses uncacheable and had the load
// balancer's probe minting a throwaway visitor on every check. See §3.3.

// 4. JWT — decorates app with jwtVerify (no interception)
app.register(fastifyJwt, {
  secret: env.JWT_SECRET,
})

// 5. Request lifecycle — JWT extraction, userId population, request/response logging
app.register(requestLifecycle)

// 5.5 Request deadline — establishes the single clock a request is measured
// against, linked to the client disconnecting. Registered before routes so the
// handler can hand it straight to its use-case.
app.register(requestDeadline)

// 5.7 Input hygiene — NUL characters never reach a handler (Postgres cannot store them).
app.register(rejectNulCharacters)

// 6. Error handler — catches anything thrown by plugins and routes
app.register(errorHandler)

// 6.5 API reference — after the error handler, so its routes answer failures
// through it (sanitised) instead of Fastify's default, which echoes internals.
if (serveApiDocs) {
  app.register(scalarApiReference, {
    routePrefix: '/docs',
  })
}

// 7. Routes
app.register(appModule)

// Graceful shutdown — application-level resource cleanup
app.addHook('onClose', async () => {
  logger.info('Finalizando as conexões do RateLimiter e Redis...')

  try {
    RedisRateLimiter.destroyInstance()
    logger.info('RateLimiter finalizado com sucesso')
  } catch (error) {
    logger.error(error, 'Erro ao finalizar o RateLimiter')
  }

  try {
    await closeAllRedisConnections()
    logger.info('Conexões do Redis fechadas')
  } catch (error) {
    logger.error(error, 'Erro ao fechar as conexões do Redis')
  }
})
