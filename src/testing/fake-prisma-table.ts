type Row = Record<string, unknown>
type Where = Record<string, unknown>

const isPlain = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !(value instanceof Date)
const comparable = (value: unknown) => (value instanceof Date ? value.getTime() : value)

const OPERATORS: Record<string, (value: never, operand: never) => boolean> = {
  lt: (value: number, operand: number) => value !== null && value < operand,
  lte: (value: number, operand: number) => value !== null && value <= operand,
  gt: (value: number, operand: number) => value !== null && value > operand,
  not: (value: unknown, operand: unknown) => value !== operand,
  in: (value: unknown, operand: unknown[]) => operand.includes(value),
}

function matchesField(value: unknown, condition: unknown): boolean {
  if (condition === undefined) return true
  if (!isPlain(condition)) return comparable(value) === comparable(condition)
  return Object.entries(condition).every(
    ([operator, operand]) =>
      operand === undefined || OPERATORS[operator](comparable(value) as never, comparable(operand) as never),
  )
}

function matches(row: Row, where: Where = {}): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === 'AND') return [condition].flat().every((part) => matches(row, part as Where))
    if (key === 'OR') return (condition as Where[]).some((part) => matches(row, part))
    return matchesField(row[key], condition)
  })
}

function changed(row: Row, data: Row): Row {
  const next = { ...row }
  for (const [key, value] of Object.entries(data)) {
    if (!isPlain(value) || key === 'payload') next[key] = value
    else next[key] = (row[key] as number) + Number(value.increment ?? 0) - Number(value.decrement ?? 0)
  }
  return next
}

/**
 * The little of a Prisma table the repositories use, over an array: their unit specs run the
 * same contract as Postgres without Docker. The real thing is in the integration specs.
 */
export function fakePrismaTable(defaults: () => Row, uniqueKey: string) {
  let rows: Row[] = []
  let nextId = 1

  const insert = (data: Row) => {
    const row = { id: nextId++, ...defaults(), ...data }
    rows.push(row)
    return row
  }
  const select = (where?: Where, orderBy?: Row, take = Infinity) => {
    const [[field, direction] = ['id', 'asc']] = Object.entries(orderBy ?? {})
    const sign = direction === 'desc' ? -1 : 1
    const order = (row: Row) => Number(comparable(row[field]))
    return rows
      .filter((row) => matches(row, where))
      .sort((a, b) => sign * (order(a) - order(b) || Number(a.id) - Number(b.id)))
      .slice(0, take)
  }
  const pick = (row: Row, fields?: Row) =>
    fields ? Object.fromEntries(Object.keys(fields).map((field) => [field, row[field]])) : { ...row }

  return {
    clear: () => {
      rows = []
    },
    create: async ({ data }: { data: Row }) => insert(data),
    createMany: async ({ data }: { data: Row }) => {
      if (rows.some((row) => row[uniqueKey] === data[uniqueKey])) return { count: 0 }
      insert(data)
      return { count: 1 }
    },
    findUnique: async ({ where, select: fields }: { where: Where; select?: Row }) => {
      const found = select(where).at(0)
      return found ? pick(found, fields) : null
    },
    findMany: async (query: { where?: Where; orderBy?: Row; take?: number; select?: Row } = {}) =>
      select(query.where, query.orderBy, query.take).map((row) => pick(row, query.select)),
    updateMany: async ({ where, data }: { where: Where; data: Row }) => {
      const chosen = new Set(select(where))
      rows = rows.map((row) => (chosen.has(row) ? changed(row, data) : row))
      return { count: chosen.size }
    },
    deleteMany: async ({ where }: { where?: Where } = {}) => {
      const chosen = new Set(select(where))
      rows = rows.filter((row) => !chosen.has(row))
      return { count: chosen.size }
    },
    count: async ({ where }: { where?: Where } = {}) => select(where).length,
    aggregate: async ({ where, _min }: { where: Where; _min: Row }) => {
      const [field] = Object.keys(_min)
      const values = select(where).flatMap((row) => (row[field] === null ? [] : [Number(comparable(row[field]))]))
      return { _min: { [field]: values.length === 0 ? null : new Date(Math.min(...values)) } }
    },
  }
}
