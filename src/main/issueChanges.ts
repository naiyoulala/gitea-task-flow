import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { Issue, IssueChange, IssueChanges } from '../shared/types'

interface Entry {
  number: number
  body: string
  comments: number
  version: string
  readRevision: number
  pending?: IssueChange
}
export interface ChangeState { schema: 1; initialized: boolean; revision: number; entries: Record<string, Entry> }
export interface ChangeStorage {
  load(key: string): Promise<{ state?: ChangeState; warning?: string }>
  save(key: string, state: ChangeState, check: () => void): Promise<void>
}
const empty = (): ChangeState => ({ schema: 1, initialized: false, revision: 0, entries: {} })
const digest = (value: string): string => createHash('sha256').update(value).digest('hex')
const fingerprint = (issue: Issue) => ({ body: digest(issue.body || ''), comments: issue.comments })
export const changeScope = (baseUrl: string, userId: number, repoId: number): string => digest(JSON.stringify([baseUrl, userId, repoId]))

export class MemoryChangeStorage implements ChangeStorage {
  private states = new Map<string, ChangeState>()
  async load(key: string) { return { state: structuredClone(this.states.get(key)) } }
  async save(key: string, state: ChangeState, check: () => void) { check(); this.states.set(key, structuredClone(state)) }
}

export function validState(value: unknown): value is ChangeState {
  if (!value || typeof value !== 'object') return false
  const state = value as ChangeState
  if (state.schema !== 1 || typeof state.initialized !== 'boolean' || !Number.isSafeInteger(state.revision) || state.revision < 0 || !state.entries || typeof state.entries !== 'object' || Array.isArray(state.entries)) return false
  return Object.entries(state.entries).every(([id, entry]) => /^\d+$/.test(id) && entry && Number.isSafeInteger(entry.number) && entry.number > 0
    && typeof entry.body === 'string' && /^[a-f0-9]{64}$/.test(entry.body) && Number.isSafeInteger(entry.comments) && entry.comments >= 0
    && typeof entry.version === 'string' && !!entry.version && Number.isSafeInteger(entry.readRevision) && entry.readRevision >= 0 && entry.readRevision <= state.revision
    && (!entry.pending || (['new', 'changed'].includes(entry.pending.kind) && typeof entry.pending.body === 'boolean' && typeof entry.pending.comments === 'boolean')))
}

export class FileChangeStorage implements ChangeStorage {
  constructor(private directory: string) {}
  private file(key: string): string {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid snapshot key')
    return join(this.directory, `${key}.json`)
  }
  async load(key: string): Promise<{ state?: ChangeState; warning?: string }> {
    const file = this.file(key)
    let raw: string
    try { raw = await readFile(file, 'utf8') }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error }
    let state: unknown
    try { state = JSON.parse(raw) } catch { /* Quarantine malformed snapshots below. */ }
    if (validState(state)) return { state }
    await rename(file, `${file}.corrupt-${randomUUID()}`)
    return { warning: '本地变更记录损坏，已保留副本并重新建立基线。' }
  }
  async save(key: string, state: ChangeState, check: () => void): Promise<void> {
    const file = this.file(key), temporary = `${file}.${randomUUID()}.tmp`
    await mkdir(this.directory, { recursive: true })
    try {
      await writeFile(temporary, JSON.stringify(state), 'utf8')
      check()
      await rename(temporary, file)
    } finally { await unlink(temporary).catch(() => {}) }
  }
}

interface Loaded { state: ChangeState; warning?: string; readFailed?: boolean }
interface Receipt { key: string; id: number; number: number; version?: string; baseline: ReturnType<typeof fingerprint>; open: boolean }

// Each transaction is serialized, including reads, acknowledgements and disk replacement.
export class IssueChangeTracker {
  private loaded = new Map<string, Loaded>()
  private queue: Promise<unknown> = Promise.resolve()
  private receipts = new Map<string, Receipt>()
  constructor(private storage: ChangeStorage = new MemoryChangeStorage()) {}
  private run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work)
    this.queue = result.catch(() => {})
    return result
  }
  private async state(key: string): Promise<Loaded> {
    let loaded = this.loaded.get(key)
    if (!loaded) {
      try { const result = await this.storage.load(key); loaded = { state: result.state || empty(), warning: result.warning } }
      catch { loaded = { state: empty(), readFailed: true, warning: '无法读取本地变更记录，本次记录仅在当前会话中保留，请检查存储权限后重启应用。' } }
      this.loaded.set(key, loaded)
    }
    return loaded
  }
  private view(loaded: Loaded): IssueChanges {
    return { revision: loaded.state.revision, items: Object.fromEntries(Object.entries(loaded.state.entries).filter(([, entry]) => entry.pending).map(([id, entry]) => [id, { ...entry.pending! }])), warning: loaded.warning }
  }
  private async commit(key: string, loaded: Loaded, next: ChangeState, check: () => void): Promise<void> {
    check()
    if (!loaded.readFailed) {
      try {
        await this.storage.save(key, next, check)
        if (loaded.warning?.startsWith('无法保存')) loaded.warning = undefined
      } catch {
        check() // Cancellation is not a storage failure and must not publish this transaction.
        loaded.warning = '无法保存本地变更记录，本次标记和已读状态可能在重启后丢失，请检查存储权限。'
      }
    }
    loaded.state = next
  }
  read(key: string, check: () => void): Promise<IssueChanges> {
    return this.run(async () => { const loaded = await this.state(key); check(); return this.view(loaded) })
  }
  // Keep remote writes and their local baseline update in one serialized transaction.
  // A refresh cannot observe our write before its baseline has been advanced.
  saveLocalIssue(key: string, save: () => Promise<Issue>, original: Issue | undefined, check: () => void): Promise<Issue> {
    return this.run(async () => {
      const loaded = await this.state(key); check()
      const issue = await save(); check()
      if (issue.state !== 'open' || issue.pull_request) return issue
      const next = structuredClone(loaded.state), previous = next.entries[issue.id]
      next.revision++
      const baseline = previous || { number: issue.number, ...fingerprint(original || issue), version: randomUUID(), readRevision: 0 }
      // Only acknowledge the body we actually saved. Concurrent comments and existing
      // unread reasons must survive metadata-only edits.
      if (!original || original.body !== issue.body) {
        baseline.body = digest(issue.body || '')
        if (baseline.pending) {
          baseline.pending.body = false
          if (baseline.pending.kind === 'changed' && !baseline.pending.comments) baseline.pending = undefined
        }
      }
      next.entries[issue.id] = { ...baseline, version: randomUUID(), readRevision: next.revision }
      await this.commit(key, loaded, next, check)
      return issue
    })
  }
  changeLocalCommentCount<T>(key: string, number: number, delta: 1 | -1, write: () => Promise<T>, check: () => void): Promise<T> {
    return this.run(async () => {
      const loaded = await this.state(key); check()
      const result = await write(); check()
      const next = structuredClone(loaded.state)
      const entry = Object.values(next.entries).find(entry => entry.number === number)
      if (entry) {
        // Apply only our successful change, not the server's total: another
        // person's simultaneous comment must still be detected on the next refresh.
        next.revision++; entry.comments = Math.max(0, entry.comments + delta); entry.version = randomUUID(); entry.readRevision = next.revision
        await this.commit(key, loaded, next, check)
      }
      return result
    })
  }
  observe(key: string, issues: Issue[], startedRevision: number, check: () => void): Promise<IssueChanges> {
    return this.run(async () => {
      const loaded = await this.state(key); check()
      const old = loaded.state, next = empty()
      next.initialized = true; next.revision = old.revision + 1
      for (const issue of issues.filter(item => item.state === 'open' && !item.pull_request)) {
        const previous = old.entries[issue.id]
        // A list request started before the user read the detail must not undo that acknowledgement.
        if (previous && previous.readRevision > startedRevision) { next.entries[issue.id] = structuredClone(previous); continue }
        const current = fingerprint(issue)
        const body = !!previous && previous.body !== current.body
        const comments = !!previous && current.comments > previous.comments
        const pending = previous?.pending ? { ...previous.pending } : undefined
        const entry: Entry = { number: issue.number, ...current, version: previous?.version || randomUUID(), readRevision: previous?.readRevision || 0, pending }
        if (old.initialized && !previous) entry.pending = { kind: 'new', body: false, comments: false }
        if (body || comments) entry.pending = { kind: pending?.kind || 'changed', body: !!pending?.body || body, comments: !!pending?.comments || comments }
        if (previous && (previous.body !== current.body || previous.comments !== current.comments)) entry.version = randomUUID()
        next.entries[issue.id] = entry
      }
      for (const [id, entry] of Object.entries(old.entries)) if (!next.entries[id] && entry.readRevision > startedRevision) next.entries[id] = structuredClone(entry)
      await this.commit(key, loaded, next, check)
      return this.view(loaded)
    })
  }
  // A bulk reset establishes a fresh baseline, including entries not previously observed.
  reset(snapshots: Array<{ key: string; issues: Issue[] }>, check: () => void): Promise<IssueChanges[]> {
    return this.run(async () => {
      const prepared = await Promise.all(snapshots.map(async ({ key, issues }) => {
        const loaded = await this.state(key), next = empty()
        next.initialized = true; next.revision = loaded.state.revision + 1
        for (const issue of issues.filter(item => item.state === 'open' && !item.pull_request)) {
          next.entries[issue.id] = { number: issue.number, ...fingerprint(issue), version: randomUUID(), readRevision: next.revision }
        }
        return { key, loaded, next }
      }))
      check()
      for (const { key, loaded, next } of prepared) {
        await this.commit(key, loaded, next, check)
        for (const [token, receipt] of this.receipts) if (receipt.key === key) this.receipts.delete(token)
      }
      return prepared.map(({ loaded }) => this.view(loaded))
    })
  }
  // Capture before starting the detail request; an intervening content change invalidates its receipt.
  capture(key: string, number: number, check: () => void): Promise<string | undefined> {
    return this.run(async () => { const loaded = await this.state(key); check(); return Object.values(loaded.state.entries).find(entry => entry.number === number)?.version })
  }
  receipt(key: string, issue: Issue, version?: string): string {
    // Desktop and agent can read the same version before either acknowledges it.
    const baseline = fingerprint(issue), open = issue.state === 'open'
    for (const [token, receipt] of this.receipts) {
      if (receipt.key !== key || receipt.id !== issue.id) continue
      if (receipt.version === version && receipt.open === open && receipt.baseline.body === baseline.body && receipt.baseline.comments === baseline.comments) return token
      this.receipts.delete(token)
    }
    if (this.receipts.size >= 256) this.receipts.delete(this.receipts.keys().next().value!)
    const token = randomUUID()
    this.receipts.set(token, { key, id: issue.id, number: issue.number, version, baseline, open })
    return token
  }
  acknowledge(key: string, number: number, token: string, check: () => void): Promise<IssueChanges> {
    return this.run(async () => {
      const loaded = await this.state(key); check()
      const receipt = this.receipts.get(token)
      if (!receipt || receipt.key !== key || receipt.number !== number) return this.view(loaded)
      this.receipts.delete(token)
      const entry = loaded.state.entries[receipt.id]
      if (!entry || !receipt.open || entry.version !== receipt.version) return this.view(loaded)
      const next = structuredClone(loaded.state)
      next.revision++
      next.entries[receipt.id] = { number, ...receipt.baseline, version: randomUUID(), readRevision: next.revision }
      await this.commit(key, loaded, next, check)
      return this.view(loaded)
    })
  }
  clearReceipts(): void { this.receipts.clear() }
}
