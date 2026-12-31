import { z } from 'zod'
import { emailSchema } from '@common/utils/email'
import { optionalPhoneSchema } from '@common/utils/phone'

const CEP_DIGITS_RE = /^\d{8}$/

export const churchSearchLeadBodySchema = z.object({
  email: z.string().trim().pipe(emailSchema),
  phone: optionalPhoneSchema,
  cep: z
    .string()
    .transform((v) => v.replaceAll(/\D/g, ''))
    .refine((v) => CEP_DIGITS_RE.test(v), 'CEP deve conter 8 dígitos'),
  mode: z.enum(['pedestrian', 'transport']),
  nearestChurchName: z
    .string()
    .trim()
    .max(200)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
})

export type ChurchSearchLeadBody = z.infer<typeof churchSearchLeadBodySchema>
