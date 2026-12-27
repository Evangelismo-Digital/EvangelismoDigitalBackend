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
  // Same leniency as the opt-in below: anything but `true` drops the decision, never the contact.
  religiousDataConsent: z.unknown().optional().meta({
    description:
      'Maior de 18 anos e autoriza o uso da informação religiosa (LGPD, art. 11). Sem `true`, `decisaoPorCristo` é descartado.',
  }),
  location: z.string().optional(),
  // Explicit marketing e-mail opt-in. Deliberately lenient: any value is accepted
  // here so a malformed opt-in can never fail the form; the server then treats
  // ONLY the JSON boolean `true` as consent (evaluateMarketingSignup).
  marketingOptIn: z
    .unknown()
    .optional()
    .meta({ description: 'Opt-in explícito para e-mails de marketing do ApologetIA. Só `true` inscreve.' }),
})
