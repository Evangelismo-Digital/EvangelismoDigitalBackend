import z from 'zod'
import { MAX_LATITUDE, MAX_LONGITUDE, MIN_LATITUDE, MIN_LONGITUDE } from '@common/constants/geo'
import { VALIDATION_LIMITS } from '@common/constants/validation-limits'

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

export const createChurchBodySchema = z.object({
  name: z
    .string()
    .min(VALIDATION_LIMITS.CHURCH_NAME_MIN, `O nome deve ter no mínimo ${VALIDATION_LIMITS.CHURCH_NAME_MIN} caracteres`)
    .transform((val) => val.toLowerCase()),
  address: z
    .string()
    .min(
      VALIDATION_LIMITS.CHURCH_ADDRESS_MIN,
      `O endereço deve ter no mínimo ${VALIDATION_LIMITS.CHURCH_ADDRESS_MIN} caracteres`,
    )
    .transform((val) => val.toLowerCase()),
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
