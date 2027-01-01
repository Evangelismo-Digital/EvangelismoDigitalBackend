/** The few commands the e-mail delivery uses, in memory. `breakNext` makes one call fail, as an outage would. */
export function fakeRedis() {
  const values = new Map<string, string>()
  const ttls = new Map<string, number>()
  const broken = new Set<string>()

  function guard(command: string) {
    if (broken.delete(command)) throw new Error('Redis went away')
  }

  const commands = {
    set: async (key: string, value: string, _ex?: 'EX', seconds?: number, mode?: 'NX') => {
      guard('set')
      if (mode === 'NX' && values.has(key)) return null
      values.set(key, value)
      if (seconds !== undefined) ttls.set(key, seconds)
      return 'OK'
    },
    get: async (key: string) => {
      guard('get')
      return values.get(key) ?? null
    },
    del: async (key: string) => {
      guard('del')
      return Number(values.delete(key))
    },
    multi: () => {
      const queued: (() => void)[] = []
      const chain = {
        incr: (key: string) => {
          queued.push(() => values.set(key, String(Number(values.get(key) ?? 0) + 1)))
          return chain
        },
        expire: (key: string, seconds: number) => {
          queued.push(() => ttls.set(key, seconds))
          return chain
        },
        exec: async () => {
          guard('exec')
          for (const command of queued) command()
          return []
        },
      }
      return chain
    },
  }

  return {
    ...commands,
    ttlOf: (key: string) => ttls.get(key),
    breakNext: (command: 'set' | 'get' | 'del' | 'exec') => broken.add(command),
    clear: () => {
      values.clear()
      ttls.clear()
      broken.clear()
    },
  }
}
