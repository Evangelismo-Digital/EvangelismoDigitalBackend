/**
 * Shared attacker toolkit for the security regression suite (`npm run test:security`).
 *
 * Every request goes through `app.inject` with its own `remoteAddress`, so each
 * test is a different client to the Redis-backed rate limiter: a suite re-run
 * inside the same minute, or a sibling file, can never exhaust a test's budget.
 */
import { randomInt, randomUUID } from 'node:crypto'
import { hash } from 'bcryptjs'
import type { InjectOptions, LightMyRequestResponse } from 'fastify'
import { app } from 'app'
import { prisma } from '@infra/database/prisma'

export type Role = 'ADMIN' | 'DEFAULT'

/** The login secret every test account is created with. */
export const KNOWN_CREDENTIAL = 'Senha-Forte-123!'

/** A client address no other test uses (RFC 6598 shared space, random per call). */
export function freshIp(): string {
  return `100.${randomInt(64, 128)}.${randomInt(0, 256)}.${randomInt(1, 255)}`
}

/** A tag unique to this run, so lookups only ever match rows this file created. */
export function uniqueTag(prefix = 'sec'): string {
  return `${prefix}${randomUUID().replaceAll('-', '').slice(0, 12)}`
}

/** A CPF with valid check digits (the API validates them), random enough to stay unique. */
export function validCpf(): string {
  const digits = Array.from({ length: 9 }, () => randomInt(0, 10))
  for (const length of [9, 10]) {
    const sum = digits.slice(0, length).reduce((total, digit, index) => total + digit * (length + 1 - index), 0)
    const rest = (sum * 10) % 11
    digits.push(rest === 10 ? 0 : rest)
  }
  return digits.join('')
}

export async function createUser(role: Role = 'DEFAULT') {
  const username = uniqueTag(role === 'ADMIN' ? 'adm' : 'usr')
  return prisma.user.create({
    data: {
      name: `Usuario ${username}`,
      username,
      email: `${username}@example.com`,
      cpf: validCpf(),
      passwordHash: await hash(KNOWN_CREDENTIAL, 4),
      role,
    },
  })
}

export function tokenFor(
  user: { publicId: string; role: Role },
  options: { expiresIn?: string | number } = {},
): string {
  return app.jwt.sign({ sub: user.publicId, role: user.role }, options)
}

interface Call extends Omit<InjectOptions, 'remoteAddress'> {
  token?: string
  ip?: string
}

export function call({ token, ip = freshIp(), headers = {}, ...options }: Call): Promise<LightMyRequestResponse> {
  return app.inject({
    ...options,
    remoteAddress: ip,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
  })
}

/** Base64url without padding, as JWT segments are written. */
export const b64url = (value: unknown) =>
  Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url')
