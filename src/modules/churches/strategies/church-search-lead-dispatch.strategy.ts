import React from 'react'
import { render } from '@react-email/render'
import {
  IOutboxDispatchPlan,
  IOutboxDispatchStrategy,
} from '@infra/outbox/interfaces/outbox-dispatch-strategy.interface'
import { IOutboxEvent } from '@infra/outbox/repositories/outbox-repository.interface'
import { Result, ok, err } from '@common/utils/result'
import { AppError } from '@common/errors/app-error'
import { InvalidFormPayloadError } from '@modules/forms/errors/invalid-form-payload-error'
import { resolveStaffRecipient } from '@modules/forms/strategies/form-payload-fields'
import { ApologetiaChurchSearchStaffEmail } from '@infra/mail/templates/react/apologetia-church-search-staff'
import { buildStaffSubject } from '@infra/mail/staff-subject'
import { formatPhone } from '@common/utils/phone'
import { env } from '@config/env/index'

const TRAVEL_MODE_LABELS = {
  pedestrian: 'a pé',
  transport: 'por transporte',
} as const

function formatCep(rawCep: string): string {
  const digits = rawCep.replaceAll(/\D/g, '')
  return digits.length === 8 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : rawCep.trim()
}

function formatBrtTimestamp(isoOrDate: unknown, fallback: Date): string {
  const parsed = typeof isoOrDate === 'string' ? new Date(isoOrDate) : fallback
  const date = Number.isNaN(parsed.getTime()) ? fallback : parsed
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'medium',
    timeZone: 'America/Sao_Paulo',
  }).format(date)
}

function isTravelMode(value: unknown): value is keyof typeof TRAVEL_MODE_LABELS {
  return value === 'pedestrian' || value === 'transport'
}

interface ParsedChurchSearchLead {
  email: string
  phone: string
  cep: string
  travelModeLabel: string
  nearestChurchName: string
  searchedAtBrt: string
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function parseChurchSearchLead(event: IOutboxEvent): Result<ParsedChurchSearchLead, AppError> {
  const raw = event.payload as Record<string, unknown>
  const email = readNonEmptyString(raw.email)
  if (!email) return err(new InvalidFormPayloadError('churchSearch.email'))

  const rawCep = readNonEmptyString(raw.cep)
  if (!rawCep) return err(new InvalidFormPayloadError('churchSearch.cep'))

  if (!isTravelMode(raw.mode)) {
    return err(new InvalidFormPayloadError('churchSearch.mode'))
  }

  const rawPhone = readNonEmptyString(raw.phone)
  return ok({
    email,
    phone: rawPhone ? formatPhone(rawPhone) : 'não informado',
    cep: formatCep(rawCep),
    travelModeLabel: TRAVEL_MODE_LABELS[raw.mode],
    nearestChurchName: readNonEmptyString(raw.nearestChurchName) ?? 'nenhuma encontrada',
    searchedAtBrt: formatBrtTimestamp(raw.searchedAt, event.occurredAt),
  })
}

function buildPlainTextMessage(lead: ParsedChurchSearchLead): string {
  return [
    'Nova busca de igreja pelo site ApologetIA:',
    '',
    `Email: ${lead.email}`,
    `Telefone: ${lead.phone}`,
    `CEP: ${lead.cep}`,
    `Como vai: ${lead.travelModeLabel}`,
    `Igreja mais próxima: ${lead.nearestChurchName}`,
    `Data/Hora (BRT): ${lead.searchedAtBrt}`,
  ].join('\n')
}

/**
 * Despacho de eventos `ChurchSearchLeadCreated`: renderiza o template React Email
 * mobile-first do ApologetIA e envia pelo canal `cloudflare-worker` (0 créditos Brevo).
 */
export class ChurchSearchLeadDispatchStrategy implements IOutboxDispatchStrategy {
  constructor(private readonly staffRecipient?: string) {}

  async buildDispatch(event: IOutboxEvent): Promise<Result<IOutboxDispatchPlan, AppError>> {
    const parsed = parseChurchSearchLead(event)
    if (!parsed.success) return parsed

    const lead = parsed.value
    const html = await render(
      React.createElement(ApologetiaChurchSearchStaffEmail, {
        ...lead,
        assetsBaseUrl: env.EMAIL_ASSETS_BASE_URL,
      }),
    )

    return ok({
      emails: [
        {
          to: resolveStaffRecipient(this.staffRecipient),
          recipientKey: 'staff',
          replyTo: lead.email,
          subject: buildStaffSubject('busca-igreja', `CEP ${lead.cep}`, event.publicId),
          message: buildPlainTextMessage(lead),
          html,
          channel: 'cloudflare-worker',
          context: { type: 'church-search', recipient: 'internal' },
        },
      ],
    })
  }
}
