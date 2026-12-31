import {
  APOLOGETIA_LABEL_SPECS,
  buildApologetiaFilterSpecs,
  buildRetroactiveRules,
  type FilterAction,
  type FilterCriteria,
  type LabelColorSpec,
  type LabelSpec,
} from './mailbox-spec.ts'

export interface GmailLabel {
  id: string
  name: string
  labelListVisibility?: 'labelShow' | 'labelShowIfUnread' | 'labelHide'
  messageListVisibility?: 'show' | 'hide'
  color?: LabelColorSpec
}

export interface GmailFilter {
  id: string
  criteria: FilterCriteria
  action: FilterAction
}

export interface GmailMailboxAdapter {
  listLabels(): Promise<GmailLabel[]>
  createLabel(input: Omit<GmailLabel, 'id'>): Promise<GmailLabel>
  updateLabel(id: string, input: Omit<GmailLabel, 'id'>): Promise<GmailLabel>
  listFilters(): Promise<GmailFilter[]>
  createFilter(input: Omit<GmailFilter, 'id'>): Promise<GmailFilter>
  searchMessages(query: string): Promise<string[]>
  batchModifyMessages(ids: string[], addLabelIds: string[], removeLabelIds: string[]): Promise<void>
}

export interface SyncMailboxOptions {
  dryRun: boolean
  applyRetroactive: boolean
  archiveRetroactive?: boolean
}

export interface RetroactiveMatchReport {
  labelName: string
  query: string
  messageCount: number
  messageIds: string[]
}

export interface SyncMailboxReport {
  dryRun: boolean
  labelsCreated: string[]
  labelsUpdated: string[]
  labelsUnchanged: string[]
  filtersCreated: string[]
  filtersUnchanged: string[]
  retroactiveMatches: RetroactiveMatchReport[]
  retroactiveModifiedCount: number
}

function labelsMatchSpec(existing: GmailLabel, spec: LabelSpec): boolean {
  return (
    existing.labelListVisibility === spec.labelListVisibility &&
    existing.messageListVisibility === spec.messageListVisibility &&
    existing.color?.backgroundColor?.toLowerCase() === spec.color.backgroundColor.toLowerCase() &&
    existing.color?.textColor?.toLowerCase() === spec.color.textColor.toLowerCase()
  )
}

function sortedUnique(items?: readonly string[]): string[] {
  return [...new Set(items ?? [])].sort()
}

function sameStringList(a?: readonly string[], b?: readonly string[]): boolean {
  const left = sortedUnique(a)
  const right = sortedUnique(b)
  return left.length === right.length && left.every((val, idx) => val === right[idx])
}

function normalizeText(value?: string): string {
  return (value ?? '').trim()
}

function filtersEquivalent(existing: GmailFilter, desired: Omit<GmailFilter, 'id'>): boolean {
  return (
    normalizeText(existing.criteria.from) === normalizeText(desired.criteria.from) &&
    normalizeText(existing.criteria.to) === normalizeText(desired.criteria.to) &&
    normalizeText(existing.criteria.subject) === normalizeText(desired.criteria.subject) &&
    normalizeText(existing.criteria.query) === normalizeText(desired.criteria.query) &&
    sameStringList(existing.action.addLabelIds, desired.action.addLabelIds) &&
    sameStringList(existing.action.removeLabelIds, desired.action.removeLabelIds)
  )
}

export async function syncMailbox(
  adapter: GmailMailboxAdapter,
  options: SyncMailboxOptions,
): Promise<SyncMailboxReport> {
  const report: SyncMailboxReport = {
    dryRun: options.dryRun,
    labelsCreated: [],
    labelsUpdated: [],
    labelsUnchanged: [],
    filtersCreated: [],
    filtersUnchanged: [],
    retroactiveMatches: [],
    retroactiveModifiedCount: 0,
  }

  const existingLabels = await adapter.listLabels()
  const byName = new Map<string, GmailLabel>(existingLabels.map((l) => [l.name, l]))
  const labelIds: Record<string, string> = {}

  for (const spec of APOLOGETIA_LABEL_SPECS) {
    const existing = byName.get(spec.name)
    if (!existing) {
      report.labelsCreated.push(spec.name)
      if (options.dryRun) {
        labelIds[spec.name] = `DRY_RUN_${spec.name}`
      } else {
        const created = await adapter.createLabel(spec)
        labelIds[spec.name] = created.id
      }
      continue
    }

    labelIds[spec.name] = existing.id
    if (labelsMatchSpec(existing, spec)) {
      report.labelsUnchanged.push(spec.name)
    } else {
      report.labelsUpdated.push(spec.name)
      if (!options.dryRun) {
        await adapter.updateLabel(existing.id, spec)
      }
    }
  }

  const existingFilters = await adapter.listFilters()
  const desiredFilters = buildApologetiaFilterSpecs(labelIds)

  for (const spec of desiredFilters) {
    const desiredPayload: Omit<GmailFilter, 'id'> = {
      criteria: spec.criteria,
      action: spec.action,
    }
    const alreadyExists = existingFilters.some((f) => filtersEquivalent(f, desiredPayload))
    if (alreadyExists) {
      report.filtersUnchanged.push(spec.labelName)
      continue
    }

    report.filtersCreated.push(spec.labelName)
    if (!options.dryRun) {
      await adapter.createFilter(desiredPayload)
    }
  }

  if (options.applyRetroactive) {
    const rules = buildRetroactiveRules(labelIds)
    const removeLabelIds = options.archiveRetroactive ? ['INBOX'] : []

    for (const rule of rules) {
      const ids = await adapter.searchMessages(rule.query)
      report.retroactiveMatches.push({
        labelName: rule.labelName,
        query: rule.query,
        messageCount: ids.length,
        messageIds: ids,
      })
      if (ids.length === 0) continue

      report.retroactiveModifiedCount += ids.length
      if (!options.dryRun) {
        const addIds = [rule.labelId, ...(rule.extraAddLabelIds ?? [])]
        await adapter.batchModifyMessages(ids, addIds, removeLabelIds)
      }
    }
  }

  return report
}
