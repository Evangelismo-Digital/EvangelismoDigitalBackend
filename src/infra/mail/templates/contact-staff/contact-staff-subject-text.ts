import { buildStaffSubject } from '@infra/mail/staff-subject'

export function contactStaffSubjectTextTemplate(displayName?: string, eventPublicId?: string) {
  return buildStaffSubject('contato', displayName?.trim() || 'Novo formulário enviado', eventPublicId)
}
