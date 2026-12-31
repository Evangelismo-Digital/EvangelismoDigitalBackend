import { IFormEmailStrategy } from '@modules/forms/strategies/email-strategy.interface'
import { contactUserSubjectTextTemplate } from '@infra/mail/templates/contact-user/contact-user-subject-text'
import { contactUserTextTemplate } from '@infra/mail/templates/contact-user/contact-user-text'
import { contactStaffSubjectTextTemplate } from '@infra/mail/templates/contact-staff/contact-staff-subject-text'
import { contactStaffTextTemplate } from '@infra/mail/templates/contact-staff/contact-staff-text'
import { formatPersonDisplayName } from '@infra/mail/staff-subject'
import { ApologetiaWelcomeEmail } from '@infra/mail/templates/react/apologetia-welcome'
import { ApologetiaStaffNotificationEmail } from '@infra/mail/templates/react/apologetia-staff-notification'
import { FormPayload } from '@modules/forms/dto/form-payload.type'
import { IMailJobData } from '@infra/mail/interfaces/mail-job-data.interface'
import { Result, ok, isErr } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { env } from '@config/env/index'
import { buildStaffMailJob, buildUserMailJob, extractContactStaffData } from './form-payload-fields'
import { render } from '@react-email/render'
import React from 'react'

export class ContactEmailStrategy implements IFormEmailStrategy {
  async buildUserEmail(form: FormPayload): Promise<Result<IMailJobData, AppError>> {
    return buildUserMailJob(form, async ({ name }) => ({
      type: 'contact',
      subject: contactUserSubjectTextTemplate(name),
      message: contactUserTextTemplate(name),
      html: await render(
        React.createElement(ApologetiaWelcomeEmail, {
          name,
          decisaoPorCristo: false,
          assetsBaseUrl: env.EMAIL_ASSETS_BASE_URL,
          replyToEmail: env.BREVO_REPLY_TO_EMAIL,
        }),
      ),
    }))
  }

  async buildStaffEmail(form: FormPayload, eventPublicId?: string): Promise<Result<IMailJobData, AppError>> {
    const dataResult = extractContactStaffData(form)
    if (isErr(dataResult)) return dataResult

    const { email, name, lastName, phone, ipAddress } = dataResult.value
    const displayName = formatPersonDisplayName(name, lastName)

    return ok(
      buildStaffMailJob({
        type: 'contact',
        replyTo: email,
        subject: contactStaffSubjectTextTemplate(displayName, eventPublicId),
        message: contactStaffTextTemplate(name, email, ipAddress, phone),
        html: await render(
          React.createElement(ApologetiaStaffNotificationEmail, {
            name,
            lastName,
            email,
            phone,
            ipAddress,
            decisaoPorCristo: false,
            assetsBaseUrl: env.EMAIL_ASSETS_BASE_URL,
          }),
        ),
      }),
    )
  }
}
