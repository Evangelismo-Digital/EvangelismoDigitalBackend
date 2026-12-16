import type { FastifyPluginAsync } from 'fastify'
import fp from 'fastify-plugin'
import { HTTP_STATUS } from '@common/constants/http-status'
import { VALIDATION_ERRORS } from '@common/messages/errors/validation'
import { containsNulCharacter } from '@common/utils/contains-nul-character'

/** Refuses, as bad input, any request whose body, query or path carries a NUL character. */
const rejectNulCharactersPlugin: FastifyPluginAsync = async (app) => {
  app.addHook('preValidation', async (request, reply) => {
    if ([request.body, request.query, request.params].some(containsNulCharacter)) {
      return reply.code(HTTP_STATUS.BAD_REQUEST).send({
        message: VALIDATION_ERRORS.NUL_CHARACTER.message,
        code: VALIDATION_ERRORS.NUL_CHARACTER.code,
      })
    }
  })
}

export const rejectNulCharacters = fp(rejectNulCharactersPlugin, { name: 'reject-nul-characters' })
