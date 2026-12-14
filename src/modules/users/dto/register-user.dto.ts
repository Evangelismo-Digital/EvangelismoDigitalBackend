import { nameSchema } from '@common/dto/utils/name.dto'
import { z } from 'zod'
import { cpfSchema } from '@common/dto/utils/cpf.dto'
import { emailSchema } from '@common/utils/email'
import { usernameSchema } from '@common/dto/utils/username.dto'
import { passwordSchema } from '@common/dto/utils/password.dto'

export const registerSchema = z.object({
  name: nameSchema,
  username: usernameSchema,
  email: emailSchema,
  cpf: cpfSchema,
  password: passwordSchema,
})
