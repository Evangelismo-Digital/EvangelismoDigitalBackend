/* eslint-disable max-lines-per-function */
import { BEARER_AUTH } from '@common/docs/openapi-security'
import { FastifyInstance } from 'fastify'
import { findNearestChurches } from './controllers/find-nearest-churches.controller'
import { registerChurchSearchLead } from './controllers/register-church-search-lead.controller'
import { createChurch } from './controllers/create-church.controller'
import { verifyJwt } from '@modules/auth/guards/verify-jwt.guard'
import { verifyUserRole } from '@modules/auth/guards/verify-user-role.guard'
import { UserRole } from '@prisma/client'
import { deleteChurch } from './controllers/delete-church.controller'
import { findChurchPublicIdByName } from './controllers/find-church-publicId-by-name.controller'
import { HTTP_RATE_LIMIT_POLICIES } from '@common/plugins/policies/rate-limit'
import { HTTP_DEADLINE_POLICIES } from '@common/plugins/policies/deadline'

import { createChurchBodySchema } from '@modules/churches/dto/create-church.dto'
import { deleteChurchBodySchema } from '@modules/churches/dto/delete-church.dto'
import { findChurchByNameSchema } from '@modules/churches/dto/find-church-by-name.dto'
import { findNearestChurchesQuerySchema } from '@modules/churches/dto/find-nearest-churches.dto'
import { churchSearchLeadBodySchema } from '@modules/churches/dto/church-search-lead.dto'

import { ZodTypeProvider } from 'fastify-type-provider-zod'

export async function churchesRoutes(appInst: FastifyInstance) {
  const app = appInst.withTypeProvider<ZodTypeProvider>()
  app.get(
    '/nearest',
    {
      config: {
        rateLimit: HTTP_RATE_LIMIT_POLICIES.churches.nearest,
        deadlineMs: HTTP_DEADLINE_POLICIES.churches.nearest,
      },
      schema: {
        tags: ['Churches'],
        summary: 'Encontra as igrejas mais próximas de um CEP',
        querystring: findNearestChurchesQuerySchema,
      },
    },
    findNearestChurches,
  )

  app.post(
    '/search-leads',
    {
      config: {
        rateLimit: HTTP_RATE_LIMIT_POLICIES.churches.searchLeads,
      },
      schema: {
        tags: ['Churches'],
        summary: 'Registra lead de busca de igreja para notificação assíncrona à equipe',
        body: churchSearchLeadBodySchema,
      },
    },
    registerChurchSearchLead,
  )

  app.post(
    '/find-church-publicId-by-name',
    {
      onRequest: [verifyJwt],
      schema: {
        security: BEARER_AUTH,
        tags: ['Churches'],
        summary: 'Encontra o ID público de uma igreja pelo nome',
        body: findChurchByNameSchema,
      },
    },
    findChurchPublicIdByName,
  )

  app.post(
    '/create',
    {
      onRequest: [verifyJwt, verifyUserRole([UserRole.ADMIN])],
      schema: {
        security: BEARER_AUTH,
        tags: ['Churches'],
        summary: 'Cria uma nova igreja',
        body: createChurchBodySchema,
      },
    },
    createChurch,
  )

  app.delete(
    '/delete',
    {
      onRequest: [verifyJwt, verifyUserRole([UserRole.ADMIN])],
      schema: {
        security: BEARER_AUTH,
        tags: ['Churches'],
        summary: 'Deleta uma igreja pelo ID público',
        body: deleteChurchBodySchema,
      },
    },
    deleteChurch,
  )
}
