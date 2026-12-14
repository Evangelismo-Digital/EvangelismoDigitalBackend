import fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { rejectNulCharacters } from './reject-nul-characters.plugin'

const apps: ReturnType<typeof fastify>[] = []

async function makeApp() {
  const app = fastify()
  apps.push(app)
  await app.register(rejectNulCharacters)
  app.post('/eco/:id', async (request) => ({ body: request.body, query: request.query }))
  await app.ready()
  return app
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
})

describe('rejectNulCharacters', () => {
  it('registers under its own name, so it applies once to the whole app', () => {
    expect((rejectNulCharacters as unknown as Record<symbol, { name: string }>)[Symbol.for('plugin-meta')].name).toBe(
      'reject-nul-characters',
    )
  })

  it.each([
    ['the body', { url: '/eco/1', payload: { nome: 'Ana\u0000' } }],
    ['the query', { url: '/eco/1?busca=a%00b', payload: {} }],
    ['the path', { url: '/eco/a%00b', payload: {} }],
  ])('refuses a NUL in %s with 400 and the validation message', async (_, request) => {
    const app = await makeApp()

    const response = await app.inject({ method: 'POST', ...request })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({
      message: 'Os dados enviados contêm caracteres inválidos.',
      code: 'VALIDATION_ERROR',
    })
  })

  it('lets every other request through untouched', async () => {
    const app = await makeApp()

    const response = await app.inject({ method: 'POST', url: '/eco/1?busca=igreja', payload: { nome: 'Ana\tMaria' } })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ body: { nome: 'Ana\tMaria' }, query: { busca: 'igreja' } })
  })
})
