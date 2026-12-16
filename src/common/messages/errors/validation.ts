import { IErrorDetail } from '@common/interfaces/error-detail.interface'

export const VALIDATION_ERRORS = {
  ZOD_VALIDATION: {
    code: 'VALIDATION_ERROR',
    message: 'Dados de registro inválidos!',
  },
  NUL_CHARACTER: {
    code: 'VALIDATION_ERROR',
    message: 'Os dados enviados contêm caracteres inválidos.',
  },
} as const satisfies Record<string, IErrorDetail>
