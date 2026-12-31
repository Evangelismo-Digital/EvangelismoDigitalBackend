export type StaffNotificationCategory = 'decisao' | 'contato' | 'busca-igreja'

const CATEGORY_TAGS: Record<StaffNotificationCategory, string> = {
  decisao: '[Decisão]',
  contato: '[Contato]',
  'busca-igreja': '[Busca de Igreja]',
}

function collapseSingleLine(value: string): string {
  return value
    .replaceAll(/[\r\n\t]+/g, ' ')
    .replaceAll(/\s{2,}/g, ' ')
    .trim()
}

/**
 * Derives a deterministic 6-character uppercase protocol suffix from an Outbox
 * event publicId so every notification lands as its own Gmail conversation while
 * staying idempotent across worker retries.
 */
export function formatProtocolCode(eventPublicId?: string): string | undefined {
  if (!eventPublicId) return undefined
  const alnum = eventPublicId.replaceAll(/[^a-zA-Z0-9]/g, '').toUpperCase()
  if (!alnum) return undefined
  return alnum.slice(-6)
}

export function formatPersonDisplayName(name: string, lastName?: string): string {
  return collapseSingleLine([name, lastName ?? ''].filter(Boolean).join(' '))
}

export function buildStaffSubject(
  category: StaffNotificationCategory,
  descriptor: string,
  eventPublicId?: string,
): string {
  const tag = CATEGORY_TAGS[category]
  const cleanDescriptor = collapseSingleLine(descriptor)
  const code = formatProtocolCode(eventPublicId)
  const suffix = code ? ` — #${code}` : ''
  return cleanDescriptor ? `${tag} ${cleanDescriptor}${suffix}` : `${tag}${suffix}`
}
