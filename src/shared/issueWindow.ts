import type { Context } from './types'

export interface IssueWindowTarget { context: Context; number: number }

export function absoluteIssueTarget(text: string, baseUrl: string, repositories: string[], generation: number): IssueWindowTarget | undefined {
  const href = text.trim()
  if (/^https?:\/\/\S+$/i.test(href)) return linkedIssueTarget(href, baseUrl, repositories, generation)
}

export function linkedIssueTarget(href: string, baseUrl: string, repositories: string[], generation: number, documentUrl?: string): IssueWindowTarget | undefined {
  try {
    if (!href.trim() || href.trimStart().startsWith('#')) return
    const url = new URL(href, documentUrl), base = new URL(baseUrl)
    const prefix = base.pathname.replace(/\/+$/, '') + '/'
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== base.origin || url.username || url.password || !url.pathname.startsWith(prefix)) return
    const match = /^([^/]+)\/([^/]+)\/issues\/([1-9]\d*)\/?$/.exec(url.pathname.slice(prefix.length))
    if (!match) return
    const name = [decodeURIComponent(match[1]), decodeURIComponent(match[2])].join('/').toLowerCase()
    const repo = repositories.find(value => value.toLowerCase() === name)
    const number = Number(match[3])
    if (repo && Number.isSafeInteger(number)) return { context: { repo, generation }, number }
  } catch { /* Invalid URLs cannot identify a connected issue. */ }
}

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
