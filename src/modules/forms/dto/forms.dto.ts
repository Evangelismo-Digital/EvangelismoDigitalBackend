import { z } from 'zod'
import { emailSchema } from '@common/utils/email'
import { optionalPhoneSchema } from '@common/utils/phone'
import { VALIDATION_LIMITS } from '@common/constants/validation-limits'

export const formsSchema = z.object({
  name: z.string().trim().min(VALIDATION_LIMITS.FORM_NAME_MIN).max(VALIDATION_LIMITS.NAME_MAX),
  lastName: z.string().trim().min(VALIDATION_LIMITS.FORM_NAME_MIN).max(VALIDATION_LIMITS.NAME_MAX),
  email: emailSchema,
  phone: optionalPhoneSchema,
  decisaoPorCristo: z.boolean(),
  location: z.string().optional(),
  // Explicit marketing e-mail opt-in. Deliberately lenient: any value is accepted
  // here so a malformed opt-in can never fail the form; the server then treats
  // ONLY the JSON boolean `true` as consent (evaluateMarketingSignup).
  marketingOptIn: z
    .unknown()
    .optional()
    .meta({ description: 'Opt-in explícito para e-mails de marketing do ApologetIA. Só `true` inscreve.' }),
})
