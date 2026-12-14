import z from 'zod'
import { VALIDATION_LIMITS } from '@common/constants/validation-limits'

/** A person's name: the one rule for registration and for every profile update. */
export const nameSchema = z.string().trim().min(VALIDATION_LIMITS.NAME_MIN).max(VALIDATION_LIMITS.NAME_MAX)
