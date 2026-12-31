import {
  IOutboxDispatchPlan,
  IOutboxDispatchStrategy,
} from '@infra/outbox/interfaces/outbox-dispatch-strategy.interface'
import { IOutboxEvent } from '@infra/outbox/repositories/outbox-repository.interface'
import { PasswordResetRequestedPayload } from '@infra/outbox/interfaces/outbox-event-input'
import { Result, ok, err, isErr } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { InvalidPasswordResetPayloadError } from '@modules/auth/errors/invalid-password-reset-payload-error'
import { EMAIL_CONSTANTS } from '@common/messages/constants/email/email'
import { PASSWORD_RESET_CONSTANTS } from '@common/messages/constants/auth/password-reset'
import {
  forgotPasswordTextTemplate,
  formatPasswordResetExpiryBrt,
} from '@infra/mail/templates/forgot-password/forgot-password-text'
import { ForgotPasswordEmail } from '@infra/mail/templates/react/forgot-password'
import { render } from '@react-email/render'
import React from 'react'
import { env } from '@config/env/index'

function resolveTokenExpiryDate(
  event: IOutboxEvent,
  payload: Partial<PasswordResetRequestedPayload>,
): Date | undefined {
  if (event.expiresAt) return new Date(event.expiresAt)
  if (typeof payload.tokenExpiresAt === 'string') {
    const parsed = new Date(payload.tokenExpiresAt)
    return Number.isNaN(parsed.getTime()) ? undefined : parsed
  }
  return undefined
}

function renderForgotPasswordHtml(name: string, url: string, expiresAtFormatted?: string): Promise<string> {
  return render(
    React.createElement(ForgotPasswordEmail, {
      userName: name,
      resetUrl: url,
      appName: env.APP_NAME,
      expiresInMinutes: PASSWORD_RESET_CONSTANTS.TOKEN_EXPIRES_IN_MINUTES,
      expiresAtFormatted,
      assetsBaseUrl: env.EMAIL_ASSETS_BASE_URL,
    }),
  )
}

export class PasswordResetDispatchStrategy implements IOutboxDispatchStrategy {
  async buildDispatch(event: IOutboxEvent): Promise<Result<IOutboxDispatchPlan, AppError>> {
    const rawPayload = event.payload as Partial<PasswordResetRequestedPayload>
    const payloadResult = this.parsePayload(rawPayload)
    if (isErr(payloadResult)) return payloadResult

    const { name, email, token } = payloadResult.value
    const expiresAtFormatted = formatPasswordResetExpiryBrt(resolveTokenExpiryDate(event, rawPayload))
    const html = await renderForgotPasswordHtml(name, `${env.FRONTEND_URL}/reset-password/${token}`, expiresAtFormatted)

    return ok({
      emails: [
        {
          to: email,
          recipientKey: 'user',
          channel: 'brevo',
          subject: EMAIL_CONSTANTS.PASSWORD_RECOVERY_SUBJECT,
          message: forgotPasswordTextTemplate(name, token, expiresAtFormatted),
          context: { type: 'password-reset', recipient: 'user' },
          html,
        },
      ],
      jobOptions: {
        attempts: PASSWORD_RESET_CONSTANTS.JOB_ATTEMPTS,
        backoff: { type: 'fixed', delay: PASSWORD_RESET_CONSTANTS.JOB_BACKOFF_DELAY_MS },
      },
    })
  }

  private parsePayload(
    payload: Partial<PasswordResetRequestedPayload>,
  ): Result<{ name: string; email: string; token: string }, AppError> {
    const name = this.getStringField(payload.name, 'payload.name')
    if (isErr(name)) return name
    const email = this.getStringField(payload.email, 'payload.email')
    if (isErr(email)) return email
    const token = this.getStringField(payload.token, 'payload.token')
    if (isErr(token)) return token

    return ok({ name: name.value, email: email.value, token: token.value })
  }

  private getStringField(value: unknown, fieldName: string): Result<string, AppError> {
    if (typeof value === 'string' && value.length > 0) {
      return ok(value)
    }
    return err(new InvalidPasswordResetPayloadError(fieldName))
  }
}
