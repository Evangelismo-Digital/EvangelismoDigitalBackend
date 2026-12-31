import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { GmailFilter, GmailLabel, GmailMailboxAdapter } from './sync-mailbox.ts'

const execFileAsync = promisify(execFile)

export interface GwsAdapterOptions {
  /** Optional isolated GOOGLE_WORKSPACE_CLI_CONFIG_DIR for multi-account auth. */
  configDir?: string
}

function stripKeyringBanner(raw: string): string {
  return raw
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('Using keyring backend:'))
    .join('\n')
    .trim()
}

export class GwsGmailAdapter implements GmailMailboxAdapter {
  private readonly env: NodeJS.ProcessEnv

  constructor(options: GwsAdapterOptions = {}) {
    this.env = {
      ...process.env,
      GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND: 'file',
      ...(options.configDir ? { GOOGLE_WORKSPACE_CLI_CONFIG_DIR: options.configDir } : {}),
    }
  }

  private async runGwsJson<T>(args: string[]): Promise<T> {
    const { stdout } = await execFileAsync('gws', args, {
      env: this.env,
      maxBuffer: 10 * 1024 * 1024,
    })
    const cleaned = stripKeyringBanner(stdout)
    return (cleaned ? JSON.parse(cleaned) : {}) as T
  }

  async getProfileEmail(): Promise<string> {
    const profile = await this.runGwsJson<{ emailAddress?: string }>([
      'gmail',
      'users',
      'getProfile',
      '--params',
      JSON.stringify({ userId: 'me' }),
    ])
    return profile.emailAddress ?? 'unknown'
  }

  async listLabels(): Promise<GmailLabel[]> {
    const res = await this.runGwsJson<{ labels?: GmailLabel[] }>([
      'gmail',
      'users',
      'labels',
      'list',
      '--params',
      JSON.stringify({ userId: 'me' }),
    ])
    return res.labels ?? []
  }

  async createLabel(input: Omit<GmailLabel, 'id'>): Promise<GmailLabel> {
    return this.runGwsJson<GmailLabel>([
      'gmail',
      'users',
      'labels',
      'create',
      '--params',
      JSON.stringify({ userId: 'me' }),
      '--json',
      JSON.stringify(input),
    ])
  }

  async updateLabel(id: string, input: Omit<GmailLabel, 'id'>): Promise<GmailLabel> {
    return this.runGwsJson<GmailLabel>([
      'gmail',
      'users',
      'labels',
      'patch',
      '--params',
      JSON.stringify({ userId: 'me', id }),
      '--json',
      JSON.stringify(input),
    ])
  }

  async listFilters(): Promise<GmailFilter[]> {
    const res = await this.runGwsJson<{ filter?: GmailFilter[] }>([
      'gmail',
      'users',
      'settings',
      'filters',
      'list',
      '--params',
      JSON.stringify({ userId: 'me' }),
    ])
    return res.filter ?? []
  }

  async createFilter(input: Omit<GmailFilter, 'id'>): Promise<GmailFilter> {
    return this.runGwsJson<GmailFilter>([
      'gmail',
      'users',
      'settings',
      'filters',
      'create',
      '--params',
      JSON.stringify({ userId: 'me' }),
      '--json',
      JSON.stringify(input),
    ])
  }

  async searchMessages(query: string): Promise<string[]> {
    const res = await this.runGwsJson<{ messages?: Array<{ id: string }> }>([
      'gmail',
      'users',
      'messages',
      'list',
      '--params',
      JSON.stringify({ userId: 'me', q: query, maxResults: 500 }),
    ])
    return (res.messages ?? []).map((m) => m.id)
  }

  async batchModifyMessages(ids: string[], addLabelIds: string[], removeLabelIds: string[]): Promise<void> {
    if (ids.length === 0) return
    await this.runGwsJson([
      'gmail',
      'users',
      'messages',
      'batchModify',
      '--params',
      JSON.stringify({ userId: 'me' }),
      '--json',
      JSON.stringify({ ids, addLabelIds, removeLabelIds }),
    ])
  }
}
