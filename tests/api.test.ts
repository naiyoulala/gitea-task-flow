import { describe, expect, it, vi } from 'vitest'
import { GiteaClient, issuePayload, normalizeBaseUrl } from '../src/main/api'
import { issueForm } from '../src/shared/issueForm'
import { connection, input, issue, milestone, project, repository } from './fixtures'
function response(data: unknown, status = 200, headers?: Record<string, string>): Response { return new Response(JSON.stringify(data), { status, headers }) }
function clientWith(responses: Response[]) { const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => { const next = responses.shift(); if (!next) throw new Error('unexpected request'); return next }); return { client: new GiteaClient(connection, fetcher), fetcher } }
describe('Gitea API', () => {
  it.each([
    { name: '直接协作者有写权限', direct: 'write', issues: 'read', member: false, push: false, expected: true },
    { name: '直接协作者只有读权限', direct: 'read', issues: 'read', member: true, push: false, expected: false },
    { name: '团队仅能推送代码', direct: '', issues: 'read', member: true, push: true, expected: false },
    { name: '团队只能写工作内容', direct: '', issues: 'write', member: true, push: false, expected: true },
    { name: '有写权限的团队不含当前用户', direct: '', issues: 'write', member: false, push: true, expected: false },
    { name: '权限查询被拒绝', direct: '', issues: '', member: false, push: true, expected: false }
  ])('仓库评论管理权限：$name', async ({ direct, issues, member, push, expected }) => {
    const repo = { ...repository, permissions: { admin: false, pull: true, push } }
    const viewer = issue.user
    const client = new GiteaClient(connection, async url => {
      const path = new URL(String(url)).pathname
      if (path.endsWith('/team/repo')) return response(repo)
      if (path.endsWith('/collaborators/' + viewer.login)) return direct ? new Response(null, { status: 204 }) : response({}, 404)
      if (path.endsWith('/permission')) return response({ permission: direct })
      if (path.endsWith('/user/teams')) return response([{ id: member ? 42 : 77 }], 200, { 'X-Total-Count': '1' })
      if (path.endsWith('/teams')) return issues ? response([{ id: 42, permission: 'write', units: ['repo.issues'], units_map: { 'repo.issues': issues } }]) : response({}, 403)
      return response([])
    })
    expect((await client.repositoryMetadata(repo.full_name, viewer)).commentAccess).toEqual({ viewerId: viewer.id, canWriteIssues: expected })
  })
  const label = { id: 4, name: '待验收', color: 'ABCDEF', description: '说明', is_archived: false, exclusive: true }
  const labelInput = { name: ' 新标签 ', color: 'aBcDeF', description: '', isArchived: false }
  it('标签定义创建与编辑使用 POST/PATCH，规范颜色并保留未编辑属性', async () => {
    const { client, fetcher } = clientWith([response(label, 201), response({ ...label, color: '#abcdef' }), response({ ...label, name: '新标签' })])
    await client.saveLabel('team/repo', labelInput)
    expect((await client.saveLabel('team/repo', labelInput, label)).name).toBe('新标签')
    expect(fetcher.mock.calls.map(call => call[1]?.method)).toEqual(['POST', 'GET', 'PATCH'])
    expect(fetcher.mock.calls[2][0]).toMatch(/\/labels\/4$/)
    expect(JSON.parse(fetcher.mock.calls[2][1]!.body as string)).toEqual({ name: '新标签', color: '#abcdef', description: '', is_archived: false })
  })
  it('标签归档及恢复只更新标签定义', async () => {
    const archived = { ...label, is_archived: true }
    const { client, fetcher } = clientWith([response(label), response(archived), response(archived), response(label)])
    expect((await client.saveLabel('team/repo', { ...labelInput, isArchived: true }, label)).is_archived).toBe(true)
    expect((await client.saveLabel('team/repo', labelInput, archived)).is_archived).toBe(false)
    expect(fetcher.mock.calls.every(([url]) => String(url).endsWith('/labels/4'))).toBe(true)
  })
  it('标签并发冲突阻止写入，权限失败不重试', async () => {
    const changed = clientWith([response({ ...label, description: '他人修改' })])
    await expect(changed.client.saveLabel('team/repo', labelInput, label)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(changed.fetcher).toHaveBeenCalledTimes(1)
    const denied = clientWith([response({}, 403)])
    await expect(denied.client.saveLabel('team/repo', labelInput)).rejects.toMatchObject({ status: 403 })
    expect(denied.fetcher).toHaveBeenCalledTimes(1)
  })
  it('非法标签名称或颜色不发送请求', async () => {
    const { client, fetcher } = clientWith([])
    for (const bad of [{ ...labelInput, name: ' ' }, { ...labelInput, color: 'red' }, { ...labelInput, color: '#123' }]) await expect(client.saveLabel('team/repo', bad)).rejects.toMatchObject({ code: 'VALIDATION' })
    expect(fetcher).not.toHaveBeenCalled()
  })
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
    expect(issuePayload({ ...input, dueDate: '2026-11-14' }, issue).due_date).toBe('2026-11-14T00:00:00Z')
    expect(issuePayload(input, issue)).not.toHaveProperty('due_date')
    expect(issuePayload({ ...input, dueDate: '' }, { ...issue, due_date: null })).not.toHaveProperty('unset_due_date')
    expect(() => issuePayload({ ...input, dueDate: '2026-13-01' })).toThrow('日期格式')
    const { client, fetcher } = clientWith([response(issue, 201), response(issue), response({ ...issue, project_id: 2 }, 201)])
    await client.saveIssue('team/repo', input)
    await client.saveIssue('team/repo', { ...input, project: 2 }, issue)
    expect(fetcher.mock.calls.map(call => call[1]?.method)).toEqual(['POST', 'GET', 'PATCH'])
    expect(JSON.parse(fetcher.mock.calls[2][1]!.body as string).project).toBe(2)
  })
  it('28.4 新建、调整和清空项目时使用 ID 数组，编辑正文保留全部关联', async () => {
    const other = { ...project, id: 2 }
    const original = { ...issue, project_id: undefined, projects: [project, other] }
    const form = issueForm(original)
    expect(form.project).toEqual([1, 2])
    expect(issuePayload(input)).toMatchObject({ project: 1, projects: [1] })
    expect(issuePayload({ ...form, project: [2] }, original)).toHaveProperty('projects', [2])
    expect(issuePayload({ ...form, project: [] }, original)).toHaveProperty('projects', [])
    expect(issuePayload({ ...form, project: [1] }, { ...original, projects: null })).toHaveProperty('projects', [1])
    const { client, fetcher } = clientWith([response({ ...original, projects: [other, project] }), response(original)])
    await client.saveIssue('team/repo', { ...form, body: '修改正文' }, original)
    const patch = JSON.parse(fetcher.mock.calls[1][1]!.body as string)
    expect(patch).not.toHaveProperty('projects')
    expect(patch).not.toHaveProperty('project')
    const changed = clientWith([response({ ...original, projects: [project] })])
    await expect(changed.client.saveIssue('team/repo', form, original)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(changed.fetcher).toHaveBeenCalledTimes(1)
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
  it('附件上传仅增加版本号时使用最新版本保存正文', async () => {
    const latest = { ...issue, content_version: issue.content_version! + 2 }
    const { client, fetcher } = clientWith([response(latest), response({ ...latest, body: '图片正文' })])
    await client.saveIssue('team/repo', { ...input, body: '图片正文' }, issue)
    expect(JSON.parse(fetcher.mock.calls[1][1]!.body as string).content_version).toBe(latest.content_version)
  })
  it('版本更新伴随正文改变仍阻止覆盖；版本同步后发生竞争仍返回冲突', async () => {
    const latest = { ...issue, content_version: issue.content_version! + 1 }
    const changed = clientWith([response({ ...latest, body: '其他人修改的正文' })])
    await expect(changed.client.saveIssue('team/repo', input, issue)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(changed.fetcher).toHaveBeenCalledTimes(1)
    const raced = clientWith([response(latest), response({}, 409)])
    await expect(raced.client.saveIssue('team/repo', input, issue)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(raced.fetcher).toHaveBeenCalledTimes(2)
    expect(JSON.parse(raced.fetcher.mock.calls[1][1]!.body as string).content_version).toBe(latest.content_version)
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
    const { client, fetcher } = clientWith([response([]), response(issue), response([newer, older], 200, { 'x-total-count': '2' }), response([]), response(newer, 201)])
    expect((await client.detail('team/repo', 1)).comments.map(c => c.id)).toEqual([1, 2])
    await client.addComment('team/repo', 1, '进展'); expect(JSON.parse(fetcher.mock.calls[4][1]!.body as string)).toEqual({ body: '进展' })
  })
  it('核对所属工作内容和评论后删除附件，重复删除无需再次写入', async () => {
    const { client, fetcher } = clientWith([response([]), response([{ id: 8 }], 200, { 'x-total-count': '1' }), response([{ id: 42 }]), new Response(null, { status: 204 }), response([])])
    await expect(client.deleteAttachment('team/repo', 3, 42, 8)).rejects.toMatchObject({ status: 404 })
    await client.deleteAttachment('team/repo', 3, 42, 8)
    await client.deleteAttachment('team/repo', 3, 42)
    const deletions = fetcher.mock.calls.filter(([, options]) => options?.method === 'DELETE')
    expect(deletions).toHaveLength(1)
    expect(deletions[0][0]).toContain('/issues/comments/8/assets/42')
  })
  it('评论归属或原文不符时停止编辑和删除，服务端拒绝时不重复提交', async () => {
    const list = response([{ id: 8, body: '最新' }], 200, { 'x-total-count': '1' })
    const { client, fetcher } = clientWith([list.clone(), list.clone(), list, response({}, 403)])
    await expect(client.deleteComment('team/repo', 3, 7, '最新')).rejects.toMatchObject({ status: 404 })
    await expect(client.editComment('team/repo', 3, 8, '旧文', '新文')).rejects.toMatchObject({ status: 409 })
    await expect(client.deleteComment('team/repo', 3, 8, '最新')).rejects.toMatchObject({ status: 403 })
    expect(fetcher.mock.calls.map(call => call[1]?.method)).toEqual(['GET', 'GET', 'GET', 'DELETE'])
    expect(fetcher.mock.calls[0][0]).toContain('/repos/team/repo/issues/3/comments?')
    expect(fetcher.mock.calls[3][0]).toContain('/repos/team/repo/issues/comments/8')
  })
  it('更新评论正文后仍展示评论列表接口返回的独立附件', async () => {
    const assets = [{ id: 9, name: 'service.log', browser_download_url: 'http://gitea.test/attachments/log' }]
    const { client } = clientWith([
      response([{ id: 8, body: '已下载', assets }], 200, { 'x-total-count': '1' }),
      response({ id: 8, body: '已核对', assets: [] })
    ])
    expect(await client.editComment('team/repo', 3, 8, '已下载', '已核对')).toMatchObject({ body: '已核对', assets })
  })
  it('读取所有状态并排除合并请求', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => {
      const path = String(url)
      if (path.includes('/projects?')) return response([project], 200, { 'x-total-count': '1' })
      if (path.includes('/milestones?')) return response([milestone], 200, { 'x-total-count': '1' })
      if (path.includes('/issues?')) return response([issue, { ...issue, id: 2, pull_request: {} }], 200, { 'x-total-count': '2' })
      if (path.endsWith('/assignees')) return response([issue.user])
      if (path.includes('/labels?')) return response([], 200, { 'x-total-count': '0' })
      return response(repository)
    })
    expect((await new GiteaClient(connection, fetcher).snapshot('team/repo', 'all')).issues).toHaveLength(1)
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('state=all&type=issues'))).toBe(true)
  })
  it.each(['open', 'closed', 'all'] as const)('快照把状态 %s 传给工作内容接口，分组仍包含历史记录', async state => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => {
      const path = String(url)
      return response(path.includes('?') || path.endsWith('/assignees') ? [] : repository, 200, { 'x-total-count': '0' })
    })
    await new GiteaClient(connection, fetcher).snapshot('team/repo', state)
    const urls = fetcher.mock.calls.map(([url]) => String(url))
    expect(urls.some(url => url.includes(`/issues?state=${state}&type=issues`))).toBe(true)
    expect(urls.some(url => url.includes('/milestones?state=all'))).toBe(true)
    expect(urls.some(url => url.includes('/projects?state=all'))).toBe(true)
  })
  it('拒绝非法 URL、空标题和空评论', async () => {
    expect(() => normalizeBaseUrl('file:///secret')).toThrow()
    expect(() => normalizeBaseUrl('https://user:secret@example.com')).toThrow()
    expect(() => issuePayload({ ...input, title: ' ' })).toThrow()
    const { client, fetcher } = clientWith([])
    await expect(client.addComment('team/repo', 1, ' ')).rejects.toThrow(); expect(fetcher).not.toHaveBeenCalled()
  })
  it('新建提交标签 ID，省略截止日期时不修改已有日期', () => {
    const newInput = { ...input, dueDate: undefined, labels: [2, 1, 2] }
    expect(issuePayload(newInput).labels).toEqual([2, 1])
    const edit = issuePayload(newInput, issue)
    expect(edit).not.toHaveProperty('labels')
    expect(edit).not.toHaveProperty('due_date')
    expect(edit).not.toHaveProperty('unset_due_date')
    expect(() => issuePayload({ ...input, labels: [0] })).toThrow()
    expect(() => issuePayload({ ...input, labels: [1.5] })).toThrow()
  })
  it('编辑通过单独的 PUT 替换和清空标签，使用服务端返回值', async () => {
    const labels = [{ id: 2, name: '待验收', color: 'abcdef' }]
    const { client, fetcher } = clientWith([response(issue), response(issue), response(labels), response({ ...issue, labels }), response({ ...issue, labels }), response([])])
    const saved = await client.saveIssue('team/repo', { ...input, labels: [2] }, issue)
    expect(saved.labels).toEqual(labels)
    expect(fetcher.mock.calls[2][0]).toMatch(/\/issues\/1\/labels$/)
    expect(fetcher.mock.calls[2][1]?.method).toBe('PUT')
    expect(JSON.parse(fetcher.mock.calls[2][1]!.body as string)).toEqual({ labels: [2] })
    expect((await client.saveIssue('team/repo', { ...input, labels: [] }, saved)).labels).toEqual([])
    expect(JSON.parse(fetcher.mock.calls[5][1]!.body as string)).toEqual({ labels: [] })
  })
  it('标签没有变化时不额外写入，标签顺序不造成冲突', async () => {
    const labels = [{ id: 1, name: 'A', color: '000000' }, { id: 2, name: 'B', color: 'ffffff' }]
    const original = { ...issue, labels }
    const { client, fetcher } = clientWith([response({ ...original, labels: [...labels].reverse() }), response(original)])
    await client.saveIssue('team/repo', { ...input, labels: [2, 1] }, original)
    expect(fetcher.mock.calls.map(call => call[1]?.method)).toEqual(['GET', 'PATCH'])
  })
  it('他人修改标签时阻止覆盖；第二步失败明确提示部分保存且不重试', async () => {
    const changed = { ...issue, labels: [{ id: 2, name: '别人添加', color: 'abcdef' }] }
    const conflict = clientWith([response(changed)])
    await expect(conflict.client.saveIssue('team/repo', input, issue)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(conflict.fetcher).toHaveBeenCalledTimes(1)
    const failed = clientWith([response(issue), response(issue), response({}, 403)])
    await expect(failed.client.saveIssue('team/repo', { ...input, labels: [2] }, issue)).rejects.toMatchObject({ code: 'PARTIAL_SAVE', message: expect.stringContaining('其他字段已保存') })
    expect(failed.fetcher).toHaveBeenCalledTimes(3)
  })
  it('PATCH 期间标签变化时不执行覆盖标签的第二步', async () => {
    const { client, fetcher } = clientWith([response(issue), response({ ...issue, labels: [{ id: 3, name: '并发新增', color: 'ffffff' }] })])
    await expect(client.saveIssue('team/repo', { ...input, labels: [2] }, issue)).rejects.toMatchObject({ code: 'PARTIAL_SAVE' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
