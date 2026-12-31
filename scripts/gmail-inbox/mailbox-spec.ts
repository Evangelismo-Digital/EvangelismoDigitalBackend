export interface LabelColorSpec {
  backgroundColor: string
  textColor: string
}

export interface LabelSpec {
  name: string
  labelListVisibility: 'labelShow' | 'labelShowIfUnread' | 'labelHide'
  messageListVisibility: 'show' | 'hide'
  color: LabelColorSpec
}

export interface FilterCriteria {
  from?: string
  to?: string
  subject?: string
  query?: string
  negatedQuery?: string
}

export interface FilterAction {
  addLabelIds?: string[]
  removeLabelIds?: string[]
  forward?: string
}

export interface FilterSpec {
  labelName: string
  criteria: FilterCriteria
  action: FilterAction
}

export interface RetroactiveRule {
  labelName: string
  labelId: string
  query: string
  extraAddLabelIds?: string[]
}

/**
 * Official Gmail API predefined palette (users.labels.create / LabelColor).
 */
export const GMAIL_ALLOWED_COLORS = new Set<string>([
  '#000000',
  '#434343',
  '#666666',
  '#999999',
  '#cccccc',
  '#efefef',
  '#f3f3f3',
  '#ffffff',
  '#fb4c2f',
  '#ffad47',
  '#fad165',
  '#16a766',
  '#43d692',
  '#4a86e8',
  '#a479e2',
  '#f691b3',
  '#f6c5be',
  '#ffe6c7',
  '#fef1d1',
  '#b9e4d0',
  '#c6f3de',
  '#c9daf8',
  '#e4d7f5',
  '#fcdee8',
  '#efa093',
  '#ffd6a2',
  '#fce8b3',
  '#89d3b2',
  '#a0eac9',
  '#a4c2f4',
  '#d0bcf1',
  '#fbc8d9',
  '#e66550',
  '#ffbc6b',
  '#fcda83',
  '#44b984',
  '#68dfa9',
  '#6d9eeb',
  '#b694e8',
  '#f7a7c0',
  '#cc3a21',
  '#eaa041',
  '#f2c960',
  '#149e60',
  '#3dc789',
  '#3c78d8',
  '#8e63ce',
  '#e07798',
  '#ac2b16',
  '#cf8933',
  '#d5ae49',
  '#0b804b',
  '#2a9c68',
  '#285bac',
  '#653e9b',
  '#b65775',
  '#822111',
  '#a46a21',
  '#aa8831',
  '#076239',
  '#1a764d',
  '#1c4587',
  '#41236d',
  '#83334c',
  '#464646',
  '#e7e7e7',
  '#0d3472',
  '#b6cff5',
  '#0d3b44',
  '#98d7e4',
  '#3d188e',
  '#e3d7ff',
  '#711a36',
  '#fbd3e0',
  '#8a1c0a',
  '#f2b2a8',
  '#7a2e0b',
  '#ffc8af',
  '#7a4706',
  '#ffdeb5',
  '#594c05',
  '#fbe983',
  '#684e07',
  '#fdedc1',
  '#0b4f30',
  '#b3efd3',
  '#04502e',
  '#a2dcc1',
  '#c2c2c2',
  '#4986e7',
  '#2da2bb',
  '#b99aff',
  '#994a64',
  '#f691b2',
  '#ff7537',
  '#ffad46',
  '#662e37',
  '#ebdbde',
  '#cca6ac',
  '#094228',
  '#42d692',
  '#16a765',
  '#757575',
  '#1e53b8',
  '#007286',
  '#7858c3',
  '#c2185b',
  '#d93025',
  '#54240e',
  '#633e04',
  '#521d28',
  '#202124',
  '#083018',
])

export const LABEL_NAMES = {
  ROOT: 'ApologetIA',
  DECISAO: 'ApologetIA/Decisão por Cristo',
  CONTATO: 'ApologetIA/Contato',
  BUSCA_IGREJA: 'ApologetIA/Busca de Igreja',
  SISTEMA: 'ApologetIA/Sistema',
  RESPONDIDOS: 'ApologetIA/Respondidos',
} as const

export const APOLOGETIA_LABEL_SPECS: readonly LabelSpec[] = [
  {
    name: LABEL_NAMES.ROOT,
    labelListVisibility: 'labelShow',
    messageListVisibility: 'show',
    color: { backgroundColor: '#1c4587', textColor: '#ffffff' },
  },
  {
    name: LABEL_NAMES.DECISAO,
    labelListVisibility: 'labelShow',
    messageListVisibility: 'show',
    color: { backgroundColor: '#cc3a21', textColor: '#ffffff' },
  },
  {
    name: LABEL_NAMES.CONTATO,
    labelListVisibility: 'labelShow',
    messageListVisibility: 'show',
    color: { backgroundColor: '#3c78d8', textColor: '#ffffff' },
  },
  {
    name: LABEL_NAMES.BUSCA_IGREJA,
    labelListVisibility: 'labelShow',
    messageListVisibility: 'show',
    color: { backgroundColor: '#16a765', textColor: '#ffffff' },
  },
  {
    name: LABEL_NAMES.SISTEMA,
    labelListVisibility: 'labelShow',
    messageListVisibility: 'show',
    color: { backgroundColor: '#f2c960', textColor: '#000000' },
  },
  {
    name: LABEL_NAMES.RESPONDIDOS,
    labelListVisibility: 'labelShow',
    messageListVisibility: 'show',
    color: { backgroundColor: '#999999', textColor: '#ffffff' },
  },
]

const APOLOGETIA_SENDER = 'equipe@apologetia.com.br'
const SYSTEM_SENDERS = 'brevo.com OR notify.cloudflare.com OR registro.br OR constantcontact.com'

export function buildApologetiaFilterSpecs(labelIds: Record<string, string>): FilterSpec[] {
  return [
    {
      labelName: LABEL_NAMES.DECISAO,
      criteria: {
        from: APOLOGETIA_SENDER,
        subject: '"[Decisão]"',
      },
      action: {
        addLabelIds: [labelIds[LABEL_NAMES.DECISAO], 'STARRED', 'IMPORTANT', 'CATEGORY_PERSONAL'],
        removeLabelIds: ['SPAM'],
      },
    },
    {
      labelName: LABEL_NAMES.CONTATO,
      criteria: {
        from: APOLOGETIA_SENDER,
        subject: '"[Contato]"',
      },
      action: {
        addLabelIds: [labelIds[LABEL_NAMES.CONTATO], 'IMPORTANT', 'CATEGORY_PERSONAL'],
        removeLabelIds: ['SPAM'],
      },
    },
    {
      labelName: LABEL_NAMES.BUSCA_IGREJA,
      criteria: {
        from: APOLOGETIA_SENDER,
        subject: '"[Busca de Igreja]"',
      },
      action: {
        addLabelIds: [labelIds[LABEL_NAMES.BUSCA_IGREJA], 'IMPORTANT', 'CATEGORY_PERSONAL'],
        removeLabelIds: ['SPAM'],
      },
    },
    {
      labelName: LABEL_NAMES.SISTEMA,
      criteria: {
        from: SYSTEM_SENDERS,
      },
      action: {
        addLabelIds: [labelIds[LABEL_NAMES.SISTEMA]],
        removeLabelIds: ['SPAM'],
      },
    },
  ]
}

export function buildRetroactiveRules(labelIds: Record<string, string>): RetroactiveRule[] {
  return [
    {
      labelName: LABEL_NAMES.DECISAO,
      labelId: labelIds[LABEL_NAMES.DECISAO],
      query: '(from:equipe@apologetia.com.br OR from:brevosend.com) (subject:"Nova decisão por Cristo registrada" OR subject:"[Decisão]")',
    },
    {
      labelName: LABEL_NAMES.CONTATO,
      labelId: labelIds[LABEL_NAMES.CONTATO],
      query: '(from:equipe@apologetia.com.br OR from:brevosend.com) (subject:"Novo formulário enviado" OR subject:"[Contato]")',
    },
    {
      labelName: LABEL_NAMES.BUSCA_IGREJA,
      labelId: labelIds[LABEL_NAMES.BUSCA_IGREJA],
      query: 'from:equipe@apologetia.com.br (subject:"Busca de igreja" OR subject:"[Busca de Igreja]")',
    },
    {
      labelName: LABEL_NAMES.SISTEMA,
      labelId: labelIds[LABEL_NAMES.SISTEMA],
      query: `from:(${SYSTEM_SENDERS})`,
    },
  ]
}
