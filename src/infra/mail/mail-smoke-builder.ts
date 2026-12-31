import React from 'react'
import { render } from '@react-email/render'
import type { SendMailRequest } from './interfaces/mail-sender.interface'
import { ApologetiaWelcomeEmail } from './templates/react/apologetia-welcome'
import { ApologetiaStaffNotificationEmail } from './templates/react/apologetia-staff-notification'
import { contactUserSubjectTextTemplate } from './templates/contact-user/contact-user-subject-text'
import { contactUserTextTemplate } from './templates/contact-user/contact-user-text'
import { contactStaffSubjectTextTemplate } from './templates/contact-staff/contact-staff-subject-text'
import { contactStaffTextTemplate } from './templates/contact-staff/contact-staff-text'
import { decisionForChristUserSubjectText } from './templates/decision-for-christ-user/decision-for-christ-user-subject-text'
import { decisionForChristUserTextTemplate } from './templates/decision-for-christ-user/decision-for-christ-user-text'
import { decisionForChristStaffSubjectText } from './templates/decision-for-christ-staff/decision-for-christ-staff-subject-text'
import { decisionForChristStaffTextTemplate } from './templates/decision-for-christ-staff/decision-for-christ-staff-text'

export type SmokeTemplateChoice = 'both' | 'welcome' | 'staff'

export interface SmokeArgs {
  to: string
  template: SmokeTemplateChoice
  decisaoPorCristo: boolean
}

export interface SmokeBuildOptions extends SmokeArgs {
  assetsBaseUrl: string
  replyToEmail?: string
}

const VALID_TEMPLATES = new Set<SmokeTemplateChoice>(['both', 'welcome', 'staff'])

function readFlag(argv: readonly string[], prefix: string): string | undefined {
  const match = argv.find((arg) => arg.startsWith(prefix))
  return match ? match.slice(prefix.length).trim() : undefined
}

function isBasicEmail(value: string): boolean {
  const at = value.indexOf('@')
  return at > 0 && at < value.length - 1
}

export function parseSmokeArgs(argv: readonly string[]): SmokeArgs {
  const to = readFlag(argv, '--to=') ?? ''
  if (!isBasicEmail(to)) {
    throw new Error(
      'Uso: npm run mail:smoke -- --to=seu@email.com [--template=both|welcome|staff] [--decision=true|false]',
    )
  }

  const rawTemplate = (readFlag(argv, '--template=') ?? 'both') as SmokeTemplateChoice
  const template: SmokeTemplateChoice = VALID_TEMPLATES.has(rawTemplate) ? rawTemplate : 'both'
  const decisaoPorCristo = readFlag(argv, '--decision=') !== 'false'

  return { to, template, decisaoPorCristo }
}

async function buildWelcomeRequest(opts: SmokeBuildOptions): Promise<SendMailRequest> {
  const html = await render(
    React.createElement(ApologetiaWelcomeEmail, {
      name: 'Pedro',
      decisaoPorCristo: opts.decisaoPorCristo,
      assetsBaseUrl: opts.assetsBaseUrl,
      replyToEmail: opts.replyToEmail,
    }),
  )
  const subject = opts.decisaoPorCristo ? decisionForChristUserSubjectText() : contactUserSubjectTextTemplate('Pedro')
  const message = opts.decisaoPorCristo ? decisionForChristUserTextTemplate('Pedro') : contactUserTextTemplate('Pedro')

  return { to: opts.to, subject, message: message.trim(), html }
}

async function buildStaffRequest(opts: SmokeBuildOptions): Promise<SendMailRequest> {
  const html = await render(
    React.createElement(ApologetiaStaffNotificationEmail, {
      name: 'Pedro',
      lastName: 'Teste',
      email: opts.to,
      phone: '(21) 98765-4321',
      location: 'Niterói, RJ',
      ipAddress: '127.0.0.1',
      decisaoPorCristo: opts.decisaoPorCristo,
      assetsBaseUrl: opts.assetsBaseUrl,
    }),
  )
  const subject = opts.decisaoPorCristo ? decisionForChristStaffSubjectText() : contactStaffSubjectTextTemplate()
  const message = opts.decisaoPorCristo
    ? decisionForChristStaffTextTemplate('Pedro', opts.to, '127.0.0.1', '(21) 98765-4321')
    : contactStaffTextTemplate('Pedro', opts.to, '127.0.0.1', '(21) 98765-4321')

  return { to: opts.to, subject, message: message.trim(), html }
}

export async function buildSmokeMailRequests(opts: SmokeBuildOptions): Promise<SendMailRequest[]> {
  const requests: SendMailRequest[] = []
  if (opts.template === 'both' || opts.template === 'welcome') {
    requests.push(await buildWelcomeRequest(opts))
  }
  if (opts.template === 'both' || opts.template === 'staff') {
    requests.push(await buildStaffRequest(opts))
  }
  return requests
}
