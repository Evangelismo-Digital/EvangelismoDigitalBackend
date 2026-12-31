import { IFormEmailStrategy } from '@modules/forms/strategies/email-strategy.interface'
import { decisionForChristUserSubjectText } from '@infra/mail/templates/decision-for-christ-user/decision-for-christ-user-subject-text'
import { decisionForChristUserTextTemplate } from '@infra/mail/templates/decision-for-christ-user/decision-for-christ-user-text'
import { decisionForChristStaffSubjectText } from '@infra/mail/templates/decision-for-christ-staff/decision-for-christ-staff-subject-text'
import { decisionForChristStaffTextTemplate } from '@infra/mail/templates/decision-for-christ-staff/decision-for-christ-staff-text'
import { formatPersonDisplayName } from '@infra/mail/staff-subject'
import { ApologetiaWelcomeEmail } from '@infra/mail/templates/react/apologetia-welcome'
import { ApologetiaStaffNotificationEmail } from '@infra/mail/templates/react/apologetia-staff-notification'
import { FormPayload } from '@modules/forms/dto/form-payload.type'
import { IMailJobData } from '@infra/mail/interfaces/mail-job-data.interface'
import { Result, ok, isErr } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { env } from '@config/env/index'
import {
  buildStaffMailJob,
  buildUserMailJob,
  optionalIpAddress,
  optionalPhone,
  optionalStringField,
  requireStringField,
  requireSubmitterIdentity,
} from './form-payload-fields'
import { render } from '@react-email/render'
import React from 'react'

export class DecisionForChristEmailStrategy implements IFormEmailStrategy {
  async buildUserEmail(form: FormPayload): Promise<Result<IMailJobData, AppError>> {
    return buildUserMailJob(form, async ({ name }) => ({
      type: 'decision-for-Christ',
      subject: decisionForChristUserSubjectText(),
      message: decisionForChristUserTextTemplate(name),
      html: await render(
        React.createElement(ApologetiaWelcomeEmail, {
          name,
          decisaoPorCristo: true,
          assetsBaseUrl: env.EMAIL_ASSETS_BASE_URL,
          replyToEmail: env.BREVO_REPLY_TO_EMAIL,
        }),
      ),
    }))
  }

  async buildStaffEmail(form: FormPayload, eventPublicId?: string): Promise<Result<IMailJobData, AppError>> {
    const identityResult = requireSubmitterIdentity(form)
    if (isErr(identityResult)) return identityResult
    const lastNameResult = requireStringField(form.lastName, 'form.lastName')
    if (isErr(lastNameResult)) return lastNameResult
    const locationResult = optionalStringField(form.location, 'form.location')
    if (isErr(locationResult)) return locationResult

    const { email, name } = identityResult.value
    const displayName = formatPersonDisplayName(name, lastNameResult.value)
    const ipAddress = optionalIpAddress(form)
    const phone = optionalPhone(form)
    const html = await renderDecisionStaffHtml({
      name,
      lastName: lastNameResult.value,
      email,
      phone,
      location: locationResult.value || undefined,
      ipAddress,
    })

    return ok(
      buildStaffMailJob({
        type: 'decision-for-Christ',
        replyTo: email,
        subject: decisionForChristStaffSubjectText(displayName, eventPublicId),
        message: decisionForChristStaffTextTemplate(name, email, ipAddress, phone),
        html,
      }),
    )
  }
}

function renderDecisionStaffHtml(
  props: Omit<React.ComponentProps<typeof ApologetiaStaffNotificationEmail>, 'decisaoPorCristo' | 'assetsBaseUrl'>,
): Promise<string> {
  return render(
    React.createElement(ApologetiaStaffNotificationEmail, {
      ...props,
      decisaoPorCristo: true,
      assetsBaseUrl: env.EMAIL_ASSETS_BASE_URL,
    }),
  )
}
