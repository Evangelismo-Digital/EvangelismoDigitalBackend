import { z } from 'zod'
import { emailSchema } from '@common/utils/email'
import { usernameSchema } from '@common/dto/utils/username.dto'
import { nameSchema } from '@common/dto/utils/name.dto'

export const updateSchema = z.object({
  name: nameSchema.optional(),
  email: emailSchema.optional(),
  username: usernameSchema.optional(),
})
