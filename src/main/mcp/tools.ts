import { createHash } from 'node:crypto'
import { McpServer, type CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { ApiError, requestLifetime } from '../api'
import type { Operations, WorkspaceIdentity } from '../operations'
import type { DashboardData, McpChangeNotice } from '../../shared/types'
import type { TransferFiles } from './files'

export const repoField = { repo: z.string().min(1).describe('授权仓库全名 owner/name') }
export const positive = z.int().positive()
export const issueFields = { ...repoField, number: positive }
export const revisionField = { revision: z.string().regex(/^[a-f0-9]{64}$/).describe('从最近一次读取获得的 revision') }
export const paging = { cursor: z.string().max(160).optional(), limit: z.int().min(1).max(200).default(50) }
export const recordSchema = z.looseObject({})
export const pageSchema = z.looseObject({ items: z.array(recordSchema), total: z.int(), nextCursor: z.string().nullable() })
export const savedSchema = z.looseObject({ record: recordSchema, revision: z.string() })
export const doneSchema = z.object({ done: z.boolean() })
export const revision = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function expectRevision(expected: string, actual: string) {
  if (expected !== actual) throw new ApiError('CONFLICT', '记录已变更，请重新读取目标并合并修改。', 409)
}
export function paginate<T>(items: T[], input: { cursor?: string; limit: number }, key: unknown) {
  const stamp = revision([key, items]).slice(0, 24)
  const [token, index] = input.cursor?.split('.') || []
  const start = input.cursor ? Number(index) : 0
  if (input.cursor && (token !== stamp || !Number.isSafeInteger(start) || start < 0 || start > items.length))
    throw new ApiError('CURSOR', '结果已变更或游标无效，请从第一页重新查询。')
  const end = start + input.limit
  return { items: items.slice(start, end), total: items.length, nextCursor: end < items.length ? stamp + '.' + end : null }
}
export class RecoveryError extends ApiError {
  constructor(message: string, readonly recovery: Record<string, unknown>) { super('PARTIAL_SAVE', message) }
}
export interface ToolEnvironment {
  backend: Operations; identity: WorkspaceIdentity; signal: AbortSignal; scope: string; files: TransferFiles
  notify: (event: McpChangeNotice) => void
  render: (data: DashboardData, signal: AbortSignal) => Promise<Uint8Array>
}

export class Toolbox {
  readonly server = new McpServer({ name: 'gitea-task-flow', version: '1.0.0' })
  constructor(readonly env: ToolEnvironment) {}
  get ops() { return this.env.backend.methods }
  context(repo: string) {
    const { identity, backend, signal } = this.env
    if (signal.aborted || backend.identity()?.generation !== identity.generation) throw new ApiError('AUTH', '请重新连接当前桌面工作区。')
    if (!identity.repositories.some(r => r.full_name === repo)) throw new ApiError('FORBIDDEN', '仓库超出密钥授权范围。')
    const context = { repo, generation: identity.generation }
    backend.checkContext(context)
    return context
  }
  targets(repos?: string[]) {
    const names = repos || this.env.identity.repositories.map(r => r.full_name)
    return [...new Set(names)].map(name => this.context(name))
  }
  changed(repo: string, number?: number, marksOnly = false) {
    this.env.notify({ generation: this.env.identity.generation, repos: [repo], number, marksOnly })
  }
  tool<S extends z.ZodRawShape>(name: string, description: string, fields: S, outputSchema: z.ZodObject, mode: 'read' | 'write' | 'destructive',
    run: (input: z.output<z.ZodObject<S>>) => Promise<Record<string, unknown>> | Record<string, unknown>) {
    const inputSchema = z.strictObject(fields)
    this.server.registerTool(name, { description, inputSchema, outputSchema,
      annotations: { readOnlyHint: mode === 'read', destructiveHint: mode === 'destructive', openWorldHint: true } },
    async (...args: unknown[]): Promise<CallToolResult> => {
      try {
        this.env.signal.throwIfAborted()
        const result = await requestLifetime.run(this.env.signal, async () => {
          const accessible = await this.env.backend.accessibleRepositories()
          const granted = this.env.identity.repositories
          this.env.identity = { ...this.env.identity, repositories: accessible.filter(r => r.has_issues && granted.some(g => g.id === r.id && g.full_name === r.full_name)) }
          const input = inputSchema.parse(args[0])
          const repo = (input as Record<string, unknown>).repo
          if (typeof repo === 'string') {
            this.context(repo)
            if (mode !== 'read' && this.env.identity.repositories.find(r => r.full_name === repo)?.archived && !name.startsWith('changes_'))
              throw new ApiError('ARCHIVED', '仓库已归档，无法修改。', 423)
          }
          return run(input)
        })
        this.env.signal.throwIfAborted()
        const content: CallToolResult['content'] = [{ type: 'text', text: JSON.stringify(result) }]
        if (typeof result.preview === 'string' && typeof result.mimeType === 'string') {
          content[0] = { type: 'text', text: JSON.stringify({ ...result, preview: undefined }) }
          content.push({ type: 'image', data: result.preview, mimeType: result.mimeType })
        }
        return { structuredContent: result, content }
      } catch (error) {
        const details = error instanceof ApiError ? { code: error.code, status: error.status, outcome: error.outcome,
          message: error.outcome === 'unknown' ? '写入结果未知，请先重新读取目标并核对，再决定是否重试。' : error.message } :
          { code: this.env.signal.aborted ? 'CANCELLED' : 'INTERNAL', message: '操作未完成，请检查连接后核对当前记录。' }
        const input = args[0] as Record<string, unknown> | undefined
        const fault = { ...details, target: { repo: input?.repo, number: input?.number, id: input?.id },
          ...(error instanceof RecoveryError ? { recovery: error.recovery } : {}) }
        return { isError: true, structuredContent: fault, content: [{ type: 'text', text: JSON.stringify(fault) }] }
      }
    })
  }
}
