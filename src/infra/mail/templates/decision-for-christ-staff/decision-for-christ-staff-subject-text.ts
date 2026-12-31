import { buildStaffSubject } from '@infra/mail/staff-subject'

export function decisionForChristStaffSubjectText(displayName?: string, eventPublicId?: string) {
  return buildStaffSubject('decisao', displayName?.trim() || 'Nova decisão por Cristo registrada', eventPublicId)
}
