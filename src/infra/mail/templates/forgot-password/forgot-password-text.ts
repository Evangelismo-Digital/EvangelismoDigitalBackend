import { env } from '@config/env/index'
import { PASSWORD_RESET_CONSTANTS } from '@common/messages/constants/auth/password-reset'

export function formatPasswordResetExpiryBrt(expiresAt?: Date): string | undefined {
  if (!expiresAt || Number.isNaN(expiresAt.getTime())) return undefined
  const formatted = new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Sao_Paulo',
  }).format(expiresAt)
  return `${formatted} (horário de Brasília, UTC-3)`
}

export function forgotPasswordTextTemplate(userName: string, token: string, expiresAtFormatted?: string) {
  const url = `${env.FRONTEND_URL}/reset-password/${token}`
  const appName = env.APP_NAME
  const validityLine = expiresAtFormatted
    ? `Este link é válido por ${PASSWORD_RESET_CONSTANTS.TOKEN_EXPIRES_IN_MINUTES} minutos (até ${expiresAtFormatted}).`
    : `Este link é válido por ${PASSWORD_RESET_CONSTANTS.TOKEN_EXPIRES_IN_MINUTES} minutos.`

  return `
Olá, ${userName}!

Recebemos uma solicitação para redefinir a sua senha. Para continuar, acesse o link abaixo:

${url}

${validityLine}

Se você não solicitou a recuperação de senha, ignore este e-mail.

Atenciosamente,
Equipe ${appName}
  `.trim()
}
