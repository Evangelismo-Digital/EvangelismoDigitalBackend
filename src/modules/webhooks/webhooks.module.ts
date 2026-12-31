import type { FastifyInstance } from 'fastify'
import { ZodTypeProvider } from 'fastify-type-provider-zod'
import { brevoWebhookBodySchema, brevoWebhookController } from './controllers/brevo-webhook.controller'

export async function webhooksRoutes(app: FastifyInstance) {
  app.withTypeProvider<ZodTypeProvider>().post(
    '/brevo',
    {
      schema: {
        tags: ['Webhooks'],
        summary: 'Recebe eventos de entregabilidade da Brevo (hard_bounce, spam, blocked) para supressão',
        body: brevoWebhookBodySchema,
      },
    },
    brevoWebhookController,
  )
}
