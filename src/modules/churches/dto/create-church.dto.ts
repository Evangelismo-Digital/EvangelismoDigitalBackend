import z from 'zod'
import { MAX_LATITUDE, MAX_LONGITUDE, MIN_LATITUDE, MIN_LONGITUDE } from '@common/constants/geo'
import { VALIDATION_LIMITS } from '@common/constants/validation-limits'

const DEFAULT_DENOMINATION = 'OTHER'
const DENOMINATION_MAX_LENGTH = 32
const PHONE_MIN_DIGITS = 10
const PHONE_MAX_DIGITS = 11

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * A coordinate given as a number or as numeric text. Plain `z.coerce.number()`
 * also turned null, "", false and [] into 0 — a church created at longitude 0
 * from `"lon": null`.
 */
const coordinate = z
  .union([
    z.number(),
    z
      .string()
      .trim()
      .min(1)
      .refine((text) => Number.isFinite(Number(text))),
  ])
  .pipe(z.coerce.number())

const optionalPhone = z
  .string()
  .trim()
  .transform((val) => val.replaceAll(/\D/g, ''))
  .refine(
    (digits) => digits.length >= PHONE_MIN_DIGITS && digits.length <= PHONE_MAX_DIGITS,
    `O telefone deve conter entre ${PHONE_MIN_DIGITS} e ${PHONE_MAX_DIGITS} dígitos`,
  )
  .nullable()
  .optional()

const optionalEmail = z
  .email('E-mail inválido')
  .transform((val) => val.trim().toLowerCase())
  .nullable()
  .optional()

const optionalWebsite = z
  .string()
  .trim()
  .refine(isHttpUrl, 'O website deve ser uma URL http(s) válida')
  .nullable()
  .optional()

export const createChurchBodySchema = z.object({
  name: z
    .string()
    .trim()
    .min(
      VALIDATION_LIMITS.CHURCH_NAME_MIN,
      `O nome deve ter no mínimo ${VALIDATION_LIMITS.CHURCH_NAME_MIN} caracteres`,
    ),
  denomination: z
    .string()
    .trim()
    .min(1)
    .max(DENOMINATION_MAX_LENGTH)
    .transform((val) => val.toUpperCase())
    .optional()
    .default(DEFAULT_DENOMINATION),
  address: z
    .string()
    .trim()
    .min(
      VALIDATION_LIMITS.CHURCH_ADDRESS_MIN,
      `O endereço deve ter no mínimo ${VALIDATION_LIMITS.CHURCH_ADDRESS_MIN} caracteres`,
    ),
  phone: optionalPhone,
  email: optionalEmail,
  website: optionalWebsite,
  lat: coordinate.pipe(
    z
      .number()
      .min(MIN_LATITUDE, `Latitude deve ser >= ${MIN_LATITUDE}`)
      .max(MAX_LATITUDE, `Latitude deve ser <= ${MAX_LATITUDE}`),
  ),
  lon: coordinate.pipe(
    z
      .number()
      .min(MIN_LONGITUDE, `Longitude deve ser >= ${MIN_LONGITUDE}`)
      .max(MAX_LONGITUDE, `Longitude deve ser <= ${MAX_LONGITUDE}`),
  ),
})

export type createChurchBodySchema = z.infer<typeof createChurchBodySchema>
