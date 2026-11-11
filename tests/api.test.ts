import { describe, expect, it, vi } from 'vitest'
import { GiteaClient, issuePayload, normalizeBaseUrl } from '../src/main/api'
import { connection, input, issue, milestone, project, repository } from './fixtures'
function response(data: unknown, status = 200, headers?: Record<string, string>): Response { return new Response(JSON.stringify(data), { status, headers }) }
function clientWith(responses: Response[]) { const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => { const next = responses.shift(); if (!next) throw new Error('unexpected request'); return next }); return { client: new GiteaClient(connection, fetcher), fetcher } }
describe('Gitea API', () => {
  it('使用认证、固定 API 前缀并禁止重定向转发密码', async () => {
    const { client, fetcher } = clientWith([response({ id: 1, login: 'tester' })]); await client.user()
    const [url, options] = fetcher.mock.calls[0]
    expect(url).toBe('http://gitea.test/api/v1/user'); expect(options?.redirect).toBe('error')
    expect((options?.headers as Record<string, string>).Authorization).toMatch(/^Basic /)
  })
  it('分页处理服务端限制，依据总数结束并去重', async () => {
    const { client, fetcher } = clientWith([response([{ id: 1 }, { id: 2 }], 200, { 'x-total-count': '3' }), response([{ id: 2 }, { id: 3 }], 200, { 'x-total-count': '3' })])
    expect(await client.list('/items')).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]); expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls[1][0]).toContain('page=2')
  })
  it('无分页元数据时读到空页，重复分页报告错误', async () => {
    const good = clientWith([response([{ id: 1 }]), response([])])
    expect(await good.client.list('/items')).toHaveLength(1)
    const bad = clientWith([response([{ id: 1 }]), response([{ id: 1 }])])
    await expect(bad.client.list('/items')).rejects.toMatchObject({ code: 'PAGINATION' })
  })
  it('分页中断不返回半份数据', async () => {
    const { client } = clientWith([response([{ id: 1 }]), response({}, 500)])
    await expect(client.list('/items')).rejects.toMatchObject({ status: 500 })
  })
  it.each([401, 403, 404, 409, 422, 423, 429])('HTTP %s 产生可展示的错误', async status => {
    const { client, fetcher } = clientWith([response({}, status)])
    await expect(client.user()).rejects.toMatchObject({ status }); expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('超时和取消可区分，写请求不重试', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, options) => new Promise((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('abort')))))
    const timed = new GiteaClient(connection, fetcher, 5)
    await expect(timed.addComment('team/repo', 1, '进展')).rejects.toMatchObject({ code: 'TIMEOUT' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    const cancelled = new GiteaClient(connection, fetcher), pending = cancelled.user(); cancelled.cancel()
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' })
  })
  it('新建和编辑字段转换，清除关联和日期并带上正文版本', async () => {
    expect(issuePayload({ ...input, project: 0, milestone: 0, assignees: [], dueDate: '' }, issue)).toMatchObject({ project: 0, milestone: 0, assignees: [], unset_due_date: true, content_version: 2 })
    expect(issuePayload(input).due_date).toBe('2026-11-13T00:00:00Z')
    const { client, fetcher } = clientWith([response(issue, 201), response(issue), response({ ...issue, project_id: 2 }, 201)])
    await client.saveIssue('team/repo', input)
    await client.saveIssue('team/repo', { ...input, project: 2 }, issue)
    expect(fetcher.mock.calls.map(call => call[1]?.method)).toEqual(['POST', 'GET', 'PATCH'])
    expect(JSON.parse(fetcher.mock.calls[2][1]!.body as string).project).toBe(2)
  })
  it('字段发生并发修改时阻止覆盖', async () => {
    const { client, fetcher } = clientWith([response({ ...issue, title: '其他人修改' })])
    await expect(client.saveIssue('team/repo', input, issue)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('正文版本竞争产生 409，不自动重新提交', async () => {
    const { client, fetcher } = clientWith([response(issue), response({}, 409)])
    await expect(client.saveIssue('team/repo', input, issue)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('关闭和重新打开工作内容', async () => {
    const closed = { ...issue, state: 'closed' as const }
    const { client, fetcher } = clientWith([response(issue), response(closed), response(closed), response(issue)])
    expect((await client.setIssueState('team/repo', issue, 'closed')).state).toBe('closed')
    expect((await client.setIssueState('team/repo', closed, 'open')).state).toBe('open')
    expect(JSON.parse(fetcher.mock.calls[1][1]!.body as string)).toEqual({ state: 'closed' })
  })
  it('项目创建、编辑和状态切换使用实例契约', async () => {
    const { client, fetcher } = clientWith([response(project, 201), response(project), response(project), response(project), response({ ...project, is_closed: true })])
    await client.saveGroup('team/repo', 'project', { title: '新项目', description: '' })
    await client.saveGroup('team/repo', 'project', { title: '改名', description: '新说明' }, project)
    await client.setGroupState('team/repo', 'project', project, true)
    expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string)).toEqual({ title: '新项目', description: '', template_type: 'none', card_type: 'images_and_text' })
    expect(JSON.parse(fetcher.mock.calls[2][1]!.body as string)).toEqual({ title: '改名', description: '新说明' })
    expect(fetcher.mock.calls[4][0]).toMatch(/\/projects\/1\/close$/)
  })
  it('里程碑创建、清空截止日期、关闭和重新打开', async () => {
    const { client, fetcher } = clientWith([response(milestone, 201), response(milestone), response(milestone), response(milestone), response(milestone), response(milestone), response(milestone)])
    await client.saveGroup('team/repo', 'milestone', { title: '新里程碑', description: '', dueDate: '2026-11-13' })
    await client.saveGroup('team/repo', 'milestone', { title: milestone.title, description: '', dueDate: '' }, milestone)
    await client.setGroupState('team/repo', 'milestone', milestone, true)
    await client.setGroupState('team/repo', 'milestone', milestone, false)
    expect(JSON.parse(fetcher.mock.calls[2][1]!.body as string).due_on).toBe('0001-01-01T00:00:00Z')
    expect(JSON.parse(fetcher.mock.calls[4][1]!.body as string).state).toBe('closed')
    expect(JSON.parse(fetcher.mock.calls[6][1]!.body as string).state).toBe('open')
  })
  it('发表评论并按时间排序已有评论', async () => {
    const older = { id: 1, body: '早', created_at: '2026-11-01T00:00:00Z' }, newer = { id: 2, body: '晚', created_at: '2026-11-02T00:00:00Z' }
    const { client, fetcher } = clientWith([response(issue), response([newer, older]), response(newer, 201)])
    expect((await client.detail('team/repo', 1)).comments.map(c => c.id)).toEqual([1, 2])
    await client.addComment('team/repo', 1, '进展'); expect(JSON.parse(fetcher.mock.calls[2][1]!.body as string)).toEqual({ body: '进展' })
  })
  it('读取所有状态并排除合并请求', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => {
      const path = String(url)
      if (path.includes('/projects?')) return response([project], 200, { 'x-total-count': '1' })
      if (path.includes('/milestones?')) return response([milestone], 200, { 'x-total-count': '1' })
      if (path.includes('/issues?')) return response([issue, { ...issue, id: 2, pull_request: {} }], 200, { 'x-total-count': '2' })
      if (path.endsWith('/assignees')) return response([issue.user])
      return response(repository)
    })
    expect((await new GiteaClient(connection, fetcher).snapshot('team/repo')).issues).toHaveLength(1)
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('state=all&type=issues'))).toBe(true)
  })
  it('拒绝非法 URL、空标题和空评论', async () => {
    expect(() => normalizeBaseUrl('file:///secret')).toThrow()
    expect(() => normalizeBaseUrl('https://user:secret@example.com')).toThrow()
    expect(() => issuePayload({ ...input, title: ' ' })).toThrow()
    const { client, fetcher } = clientWith([])
    await expect(client.addComment('team/repo', 1, ' ')).rejects.toThrow(); expect(fetcher).not.toHaveBeenCalled()
  })
})
