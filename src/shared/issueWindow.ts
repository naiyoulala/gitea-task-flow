import type { Context } from './types'

export interface IssueWindowTarget { context: Context; number: number }

export function issueWindowHash(context: Context, number: number): string {
  if (!context || typeof context.repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(context.repo)
    || !Number.isSafeInteger(context.generation) || context.generation < 0 || !Number.isSafeInteger(number) || number <= 0) {
    throw new Error('工作内容地址无效。')
  }
  return new URLSearchParams({ issue: String(number), repo: context.repo, generation: String(context.generation) }).toString()
}

export function readIssueWindow(hash: string): IssueWindowTarget | undefined {
  const params = new URLSearchParams(hash.slice(1))
  if (!params.has('issue') || !params.has('generation')) return
  const context = { repo: params.get('repo') || '', generation: Number(params.get('generation')) }
  const number = Number(params.get('issue'))
  try { issueWindowHash(context, number); return { context, number } } catch { return }
}
