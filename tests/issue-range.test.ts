import { describe, expect, it, vi } from 'vitest'
import { inIssueRange, issueDateRange, recentIssueRange } from '../src/shared/issueRange'
import { GiteaClient } from '../src/main/api'
import { connection, issue, repository } from './fixtures'

describe('工作内容更新时间范围', () => {
  it('按自然月回退，月末和闰年不溢出，并包含本地起止整天', () => {
    const range = recentIssueRange(1, new Date(2024, 2, 31, 12))
    expect(new Date(range.since)).toEqual(new Date(2024, 1, 29))
    expect(new Date(range.before)).toEqual(new Date(2024, 2, 31, 23, 59, 59, 999))
    expect(new Date(recentIssueRange(12, new Date(2024, 1, 29)).since)).toEqual(new Date(2023, 1, 28))
    expect(inIssueRange(range.since, range)).toBe(true)
    expect(inIssueRange(range.before, range)).toBe(true)
    expect(inIssueRange(new Date(Date.parse(range.since) - 1).toISOString(), range)).toBe(false)
  })
  it.each(['all', 'closed'] as const)('%s 的每页请求都在服务端限制时间，未关闭不限制', async state => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => {
      const url = new URL(String(input))
      const isIssue = url.pathname.endsWith('/issues')
      const data = isIssue ? [{ ...issue, id: Number(url.searchParams.get('page')) }] : url.search || url.pathname.endsWith('/assignees') ? [] : repository
      return new Response(JSON.stringify(data), { headers: { 'x-total-count': isIssue ? '2' : '0' } })
    })
    const client = new GiteaClient(connection, fetcher)
    const range = issueDateRange(new Date(2026, 9, 12), new Date(2026, 10, 12))
    await client.snapshot('team/repo', state, range)
    const queries = fetcher.mock.calls.map(([url]) => new URL(String(url))).filter(url => url.pathname.endsWith('/issues'))
    expect(queries).toHaveLength(2)
    for (const { searchParams } of queries) {
      expect(searchParams.get('since')).toBe(range.since)
      expect(searchParams.get('before')).toBe(range.before)
    }
    fetcher.mockClear()
    await client.snapshot('team/repo', 'open', range)
    expect(fetcher.mock.calls.every(([url]) => !String(url).includes('since=') && !String(url).includes('before='))).toBe(true)
  })
  it('拒绝无效或倒序范围，不发起请求', async () => {
    const fetcher = vi.fn<typeof fetch>(), client = new GiteaClient(connection, fetcher)
    for (const range of [{ since: 'bad', before: 'bad' }, { since: '2026-11-12T00:00:00Z', before: '2026-10-12T00:00:00Z' }]) {
      await expect(client.snapshot('team/repo', 'all', range)).rejects.toMatchObject({ code: 'VALIDATION' })
    }
    expect(fetcher).not.toHaveBeenCalled()
  })
})
