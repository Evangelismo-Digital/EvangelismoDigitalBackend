import test from 'node:test'
import assert from 'node:assert/strict'
import {
  APOLOGETIA_LABEL_SPECS,
  GMAIL_ALLOWED_COLORS,
  buildApologetiaFilterSpecs,
  buildRetroactiveRules,
} from './mailbox-spec.ts'
import { syncMailbox, type GmailFilter, type GmailLabel, type GmailMailboxAdapter } from './sync-mailbox.ts'

class InMemoryGmailAdapter implements GmailMailboxAdapter {
  labels: GmailLabel[] = []
  filters: GmailFilter[] = []
  messagesByQuery = new Map<string, string[]>()
  createdLabels: string[] = []
  updatedLabels: string[] = []
  createdFilters: GmailFilter[] = []
  modifiedBatches: Array<{ ids: string[]; addLabelIds: string[]; removeLabelIds: string[] }> = []

  private nextLabelSeq = 1
  private nextFilterSeq = 1

  async listLabels(): Promise<GmailLabel[]> {
    return [...this.labels]
  }

  async createLabel(input: Omit<GmailLabel, 'id'>): Promise<GmailLabel> {
    const created: GmailLabel = { id: `Label_${this.nextLabelSeq++}`, ...input }
    this.labels.push(created)
    this.createdLabels.push(created.name)
    return created
  }

  async updateLabel(id: string, input: Omit<GmailLabel, 'id'>): Promise<GmailLabel> {
    const idx = this.labels.findIndex((l) => l.id === id)
    const updated: GmailLabel = { id, ...input }
    if (idx >= 0) this.labels[idx] = updated
    this.updatedLabels.push(updated.name)
    return updated
  }

  async listFilters(): Promise<GmailFilter[]> {
    return [...this.filters]
  }

  async createFilter(input: Omit<GmailFilter, 'id'>): Promise<GmailFilter> {
    const created: GmailFilter = { id: `Filter_${this.nextFilterSeq++}`, ...input }
    this.filters.push(created)
    this.createdFilters.push(created)
    return created
  }

  async searchMessages(query: string): Promise<string[]> {
    return [...(this.messagesByQuery.get(query) ?? [])]
  }

  async batchModifyMessages(ids: string[], addLabelIds: string[], removeLabelIds: string[]): Promise<void> {
    this.modifiedBatches.push({ ids: [...ids], addLabelIds: [...addLabelIds], removeLabelIds: [...removeLabelIds] })
  }
}

test('APOLOGETIA_LABEL_SPECS uses only official Gmail API allowed colors and orders parent before children', () => {
  assert.equal(APOLOGETIA_LABEL_SPECS[0].name, 'ApologetIA')
  assert.deepEqual(
    APOLOGETIA_LABEL_SPECS.map((l) => l.name),
    [
      'ApologetIA',
      'ApologetIA/Decisão por Cristo',
      'ApologetIA/Contato',
      'ApologetIA/Busca de Igreja',
      'ApologetIA/Sistema',
      'ApologetIA/Respondidos',
    ],
  )
  for (const spec of APOLOGETIA_LABEL_SPECS) {
    assert.ok(
      GMAIL_ALLOWED_COLORS.has(spec.color.backgroundColor),
      `Invalid Gmail backgroundColor ${spec.color.backgroundColor} on ${spec.name}`,
    )
    assert.ok(
      GMAIL_ALLOWED_COLORS.has(spec.color.textColor),
      `Invalid Gmail textColor ${spec.color.textColor} on ${spec.name}`,
    )
  }
})

test('syncMailbox creates all 6 colored labels and 4 filters idempotently (second run creates zero duplicates)', async () => {
  const adapter = new InMemoryGmailAdapter()

  const first = await syncMailbox(adapter, { dryRun: false, applyRetroactive: false })
  assert.equal(first.labelsCreated.length, 6)
  assert.equal(first.filtersCreated.length, 4)
  assert.equal(adapter.labels.length, 6)
  assert.equal(adapter.filters.length, 4)

  // Verify Decisão por Cristo filter stars, marks important, puts in Primary, never Spam, and stays in INBOX
  const decisaoLabel = adapter.labels.find((l) => l.name === 'ApologetIA/Decisão por Cristo')
  assert.ok(decisaoLabel)
  const decisaoFilter = adapter.filters.find((f) => f.criteria.subject?.includes('Decisão'))
  assert.ok(decisaoFilter)
  assert.equal(decisaoFilter.criteria.from, 'equipe@apologetia.com.br')
  assert.ok(decisaoFilter.action.addLabelIds?.includes(decisaoLabel.id))
  assert.ok(decisaoFilter.action.addLabelIds?.includes('STARRED'))
  assert.ok(decisaoFilter.action.addLabelIds?.includes('IMPORTANT'))
  assert.ok(decisaoFilter.action.addLabelIds?.includes('CATEGORY_PERSONAL'))
  assert.ok(decisaoFilter.action.removeLabelIds?.includes('SPAM'))
  assert.ok(!decisaoFilter.action.removeLabelIds?.includes('INBOX'))

  // Second run must be a complete no-op
  const second = await syncMailbox(adapter, { dryRun: false, applyRetroactive: false })
  assert.equal(second.labelsCreated.length, 0)
  assert.equal(second.labelsUpdated.length, 0)
  assert.equal(second.filtersCreated.length, 0)
  assert.equal(adapter.labels.length, 6)
  assert.equal(adapter.filters.length, 4)
})

test('syncMailbox updates color on an existing label whose color drifted without duplicating it', async () => {
  const adapter = new InMemoryGmailAdapter()
  adapter.labels.push({
    id: 'Existing_1',
    name: 'ApologetIA/Contato',
    labelListVisibility: 'labelShow',
    messageListVisibility: 'show',
    color: { backgroundColor: '#cccccc', textColor: '#000000' },
  })

  const report = await syncMailbox(adapter, { dryRun: false, applyRetroactive: false })
  assert.deepEqual(report.labelsUpdated, ['ApologetIA/Contato'])
  assert.equal(report.labelsCreated.length, 5)
  const updated = adapter.labels.find((l) => l.id === 'Existing_1')
  assert.equal(updated?.color?.backgroundColor, '#3c78d8')
})

test('syncMailbox dryRun performs zero writes while reporting exact planned labels, filters, and retroactive matches', async () => {
  const adapter = new InMemoryGmailAdapter()
  const rules = buildRetroactiveRules({
    'ApologetIA/Decisão por Cristo': 'L_DEC',
    'ApologetIA/Contato': 'L_CON',
    'ApologetIA/Busca de Igreja': 'L_BUS',
    'ApologetIA/Sistema': 'L_SIS',
  })
  adapter.messagesByQuery.set(rules[0].query, ['msg-1', 'msg-2'])

  const report = await syncMailbox(adapter, { dryRun: true, applyRetroactive: true, archiveRetroactive: true })
  assert.equal(report.labelsCreated.length, 6)
  assert.equal(report.filtersCreated.length, 4)
  assert.equal(report.retroactiveMatches[0].messageCount, 2)
  assert.equal(adapter.createdLabels.length, 0)
  assert.equal(adapter.createdFilters.length, 0)
  assert.equal(adapter.modifiedBatches.length, 0)
})

test('syncMailbox retroactively labels matched ApologetIA/system messages and archives them from INBOX when archiveRetroactive is true', async () => {
  const adapter = new InMemoryGmailAdapter()
  const dummyIds = Object.fromEntries(APOLOGETIA_LABEL_SPECS.map((s) => [s.name, s.name]))
  const rules = buildRetroactiveRules(dummyIds)
  adapter.messagesByQuery.set(rules[0].query, ['dec-1', 'dec-2'])
  adapter.messagesByQuery.set(rules[2].query, ['bus-1'])

  const report = await syncMailbox(adapter, { dryRun: false, applyRetroactive: true, archiveRetroactive: true })
  assert.equal(report.retroactiveModifiedCount, 3)
  assert.equal(adapter.modifiedBatches.length, 2)
  assert.deepEqual(adapter.modifiedBatches[0].ids, ['dec-1', 'dec-2'])
  assert.deepEqual(adapter.modifiedBatches[0].removeLabelIds, ['INBOX'])
  assert.deepEqual(adapter.modifiedBatches[1].ids, ['bus-1'])
  assert.deepEqual(adapter.modifiedBatches[1].removeLabelIds, ['INBOX'])

  // Filter specs include Sistema rule matching Brevo, Cloudflare, Registro.br, and Constant Contact
  const filterSpecs = buildApologetiaFilterSpecs({
    'ApologetIA/Decisão por Cristo': 'L1',
    'ApologetIA/Contato': 'L2',
    'ApologetIA/Busca de Igreja': 'L3',
    'ApologetIA/Sistema': 'L4',
  })
  const sistema = filterSpecs.find((f) => f.labelName === 'ApologetIA/Sistema')
  assert.ok(sistema?.criteria.from?.includes('brevo.com'))
  assert.ok(sistema?.criteria.from?.includes('notify.cloudflare.com'))
  assert.ok(sistema?.criteria.from?.includes('registro.br'))
  assert.ok(sistema?.criteria.from?.includes('constantcontact.com'))
})
