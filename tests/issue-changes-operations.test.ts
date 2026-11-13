import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOperations } from '../src/main/operations'
import { MemoryChangeStorage } from '../src/main/issueChanges'
import { MemoryConfig } from '../src/web/memory-config'
import { connection, input, issue, repository } from './fixtures'

let current = structuredClone(issue), failPage = false, failOther = false
let pages = [structuredClone(issue)]
beforeEach(() => {
  current = structuredClone(issue); pages = [current]; failPage = false; failOther = false
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => {
    const parsed = new URL(String(url)), path = parsed.pathname
    let data: unknown = []
    if (path.endsWith('/user')) data = issue.user
    else if (path.endsWith('/user/repos')) data = [repository, { ...repository, id: 2, full_name: 'team/other' }]
    else if (path.endsWith('/repos/team/repo')) data = repository
    else if (path.endsWith('/repos/team/other')) data = { ...repository, id: 2, full_name: 'team/other' }
    else if (path.endsWith('/issues/1')) data = current
    else if (path.endsWith('/issues/1/comments')) data = Array.from({ length: current.comments }, (_, index) => ({ id: index + 1, body: '评论', user: issue.user, created_at: issue.updated_at, updated_at: issue.updated_at }))
    else if (path.endsWith('/issues')) {
      if (path.includes('/team/other/') && failOther) return new Response('{}', { status: 403 })
      if (parsed.searchParams.get('page') === '2' && failPage) return new Response('{}', { status: 403 })
      const limit = Number(parsed.searchParams.get('limit') || 50), page = Number(parsed.searchParams.get('page') || 1)
      return new Response(JSON.stringify(pages.slice((page - 1) * limit, page * limit)), { headers: { 'x-total-count': String(pages.length) } })
    }
    return new Response(JSON.stringify(data), { headers: { 'x-total-count': String(Array.isArray(data) ? data.length : 1) } })
  }))
})
afterEach(() => vi.unstubAllGlobals())
const login = async (storage = new MemoryChangeStorage()) => {
  const backend = createOperations(new MemoryConfig(), async () => {}, storage)
  await backend.methods.connect({ ...connection, selectedRepositories: ['team/repo', 'team/other'] })
  return { ...backend, storage, workspace: await backend.methods.selectRepository('team/repo') }
}

it('应用内新建、编辑、评论成功后同步持久化基线，刷新和重新登录不标记本人操作', async () => {
  const { methods, workspace, storage } = await login()
  const originalFetch = vi.mocked(fetch).getMockImplementation()!
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (init?.method === 'POST' && String(url).includes('/comments')) {
      current.comments++; pages = [current]
      return new Response(JSON.stringify({ id: current.comments, body: '本人评论', user: issue.user, created_at: issue.updated_at, updated_at: issue.updated_at }))
    }
    if (init?.method === 'POST' || init?.method === 'PATCH') {
      const payload = JSON.parse(String(init.body))
      current = { ...current, body: payload.body, title: payload.title }; pages = [current]
      return new Response(JSON.stringify(current))
    }
    return originalFetch(url, init)
  })
  const edited = await methods.saveIssue(workspace.context, input, current)
  expect((await methods.issueChanges(workspace.context)).items).toEqual({})
  await methods.addComment(workspace.context, 1, '本人评论')
  expect((await methods.refresh(workspace.context)).localChanges?.items).toEqual({})
  current = { ...edited, id: 200, number: 1, comments: 0 }
  await methods.saveIssue(workspace.context, input)
  expect((await methods.refresh(workspace.context)).localChanges?.items).toEqual({})
  await methods.logout()
  const reopened = await login(storage)
  expect(reopened.workspace.snapshot.localChanges?.items).toEqual({})
  current.comments++; pages = [current]
  expect((await reopened.methods.refresh(reopened.workspace.context)).localChanges?.items[current.id].comments).toBe(true)
  await expect(methods.issueChanges(workspace.context)).rejects.toHaveProperty('code', 'CANCELLED')
})

it('统一入口跟踪 open，all/closed 只展示标记，详情本身不确认', async () => {
  const { methods, workspace } = await login()
  expect(workspace.snapshot.localChanges?.items).toEqual({})
  current = { ...current, body: '未查看的新正文', comments: 1 }; pages = [current]
  expect((await methods.refresh(workspace.context, 'all')).localChanges?.items).toEqual({})
  expect((await methods.refresh(workspace.context, 'closed')).localChanges?.items).toEqual({})
  const changed = await methods.refresh(workspace.context)
  expect(changed.localChanges?.items[issue.id]).toEqual({ kind: 'changed', body: true, comments: true })
  const detail = await methods.detail(workspace.context, issue.number)
  expect((await methods.refresh(workspace.context, 'all')).localChanges?.items[issue.id]).toBeDefined()
  expect((await methods.ackIssueChanges(workspace.context, issue.number, detail.changeToken)).items).toEqual({})
  expect((await methods.refresh(workspace.context)).localChanges?.items).toEqual({})
})

it('分页失败不提交部分基线，恢复后检测全部变化', async () => {
  const { methods, workspace } = await login()
  pages = Array.from({ length: 101 }, (_, index) => ({ ...issue, id: issue.id + index, number: index + 1, body: '更新' }))
  failPage = true
  await expect(methods.refresh(workspace.context)).rejects.toHaveProperty('status', 403)
  const unchanged = await methods.ackIssueChanges(workspace.context, 1, 'invalid-token')
  expect(unchanged.items).toEqual({})
  failPage = false
  const result = await methods.refresh(workspace.context)
  expect(Object.keys(result.localChanges!.items)).toHaveLength(101)
  expect(result.localChanges!.items[issue.id].kind).toBe('changed')
  expect(result.localChanges!.items[issue.id + 100].kind).toBe('new')
})

it('某仓库失败不回滚另一仓库标记；退出和重建业务实例仍保留', async () => {
  const { methods, workspace, storage } = await login()
  const other = await methods.selectRepository('team/other')
  current = { ...current, body: '第一仓库变化' }; pages = [current]
  const value = await methods.refresh(workspace.context)
  failOther = true
  await expect(methods.refresh(other.context)).rejects.toHaveProperty('status', 403)
  expect(value.localChanges?.items[issue.id]).toBeDefined()
  await methods.logout()
  await expect(methods.ackIssueChanges(workspace.context, 1, 'old-token')).rejects.toHaveProperty('code', 'CANCELLED')
  const reopened = await login(storage)
  expect(reopened.workspace.snapshot.localChanges?.items[issue.id]).toBeDefined()
})

it('迟到的 open 响应不能覆盖较新的快照或清除未读', async () => {
  const { methods, workspace } = await login()
  const original = vi.mocked(fetch).getMockImplementation()!
  let finish!: () => void
  vi.mocked(fetch).mockImplementationOnce(url => new Promise(resolve => { finish = () => resolve(new Response(JSON.stringify(repository))) }))
  const old = methods.refresh(workspace.context)
  const rejected = expect(old).rejects.toHaveProperty('code', 'CANCELLED')
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  vi.mocked(fetch).mockImplementation(original)
  current = { ...current, body: '最新正文' }; pages = [current]
  const latest = await methods.refresh(workspace.context)
  expect(latest.localChanges?.items[issue.id].body).toBe(true)
  finish(); await rejected
  expect((await methods.refresh(workspace.context)).localChanges?.items[issue.id].body).toBe(true)
})

it('一键清理同步所有选中仓库最新 open 清单，后续刷新不重复提示', async () => {
  const { methods, workspace, storage } = await login()
  current = { ...current, body: '第一次修改' }; pages = [current]
  await methods.refresh(workspace.context)
  const receipt = await methods.detail(workspace.context, 1)
  current = { ...current, body: '清理时再次更新', comments: 2 }
  pages = [current, { ...current, id: 999, number: 2 }]
  vi.mocked(fetch).mockClear()
  const reset = await methods.resetIssueChanges(workspace.context)
  expect(reset.map(value => value.context.repo)).toEqual(['team/repo', 'team/other'])
  for (const value of reset) {
    expect(value.snapshot.localChanges?.items).toEqual({})
    expect(value.snapshot.issues).toHaveLength(2)
    expect(value.snapshot.issues[0].body).toBe('清理时再次更新')
  }
  const issueQueries = vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url))).filter(url => url.pathname.endsWith('/issues'))
  expect(issueQueries).toHaveLength(2)
  expect(issueQueries.every(url => url.searchParams.get('state') === 'open' && !url.searchParams.has('since'))).toBe(true)
  await methods.ackIssueChanges(workspace.context, 1, receipt.changeToken)
  expect((await methods.refresh(workspace.context)).localChanges?.items).toEqual({})
  await methods.logout()
  const reopened = await login(storage)
  expect(reopened.workspace.snapshot.localChanges?.items).toEqual({})
  current = { ...current, body: '清理后新变化' }; pages = [current]
  expect((await reopened.methods.refresh(reopened.workspace.context)).localChanges?.items[issue.id].body).toBe(true)
})

it('清理时任一仓库获取失败不清除标记，也不更新已有基线', async () => {
  const { methods, workspace } = await login()
  current = { ...current, body: '原有未读' }; pages = [current]
  const previous = await methods.refresh(workspace.context)
  current = { ...current, body: '尚未同步' }; pages = [current]
  failOther = true
  await expect(methods.resetIssueChanges(workspace.context)).rejects.toHaveProperty('status', 403)
  expect(await methods.ackIssueChanges(workspace.context, 1, 'invalid')).toEqual(previous.localChanges)
  failOther = false
  expect((await methods.resetIssueChanges(workspace.context))[0].snapshot.localChanges?.items).toEqual({})
})

it('清理期间禁止重复清理、刷新、写操作及退出，完成后解除锁定', async () => {
  const { methods, workspace } = await login()
  const original = vi.mocked(fetch).getMockImplementation()!
  let finish!: () => void
  vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(new Response(JSON.stringify(repository))) }))
  const resetting = methods.resetIssueChanges(workspace.context)
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  await expect(methods.resetIssueChanges(workspace.context)).rejects.toHaveProperty('code', 'BUSY')
  await expect(methods.refresh(workspace.context)).rejects.toHaveProperty('code', 'BUSY')
  await expect(methods.addComment(workspace.context, 1, '不应提交')).rejects.toHaveProperty('code', 'BUSY')
  await expect(methods.logout()).rejects.toHaveProperty('code', 'BUSY')
  vi.mocked(fetch).mockImplementation(original); finish()
  expect(await resetting).toHaveLength(2)
  expect((await methods.refresh(workspace.context)).localChanges?.items).toEqual({})
  await methods.logout()
})

it('清理取消之前正在获取的旧清单，旧清单不污染最新基线', async () => {
  const { methods, workspace } = await login()
  const original = vi.mocked(fetch).getMockImplementation()!
  let finish!: () => void
  vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(new Response(JSON.stringify(repository))) }))
  const pending = methods.refresh(workspace.context)
  const rejected = expect(pending).rejects.toHaveProperty('code', 'CANCELLED')
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  vi.mocked(fetch).mockImplementation(original)
  current = { ...current, body: '清理使用的最新正文' }; pages = [current]
  await methods.resetIssueChanges(workspace.context)
  finish(); await rejected
  expect((await methods.refresh(workspace.context)).localChanges?.items).toEqual({})
})

it('清理第二页失败保持所有仓库原有标记，恢复后可再次清理', async () => {
  const { methods, workspace } = await login()
  current = { ...current, body: '已有未读' }; pages = [current]
  const previous = await methods.refresh(workspace.context)
  pages = Array.from({ length: 101 }, (_, index) => ({ ...current, id: issue.id + index, number: index + 1 }))
  failPage = true
  await expect(methods.resetIssueChanges(workspace.context)).rejects.toHaveProperty('status', 403)
  expect(await methods.ackIssueChanges(workspace.context, 1, 'invalid')).toEqual(previous.localChanges)
  failPage = false
  for (const value of await methods.resetIssueChanges(workspace.context)) {
    expect(value.snapshot.issues).toHaveLength(101)
    expect(value.snapshot.localChanges?.items).toEqual({})
  }
})

it('退出后同一业务实例切换账号隔离标记，再登录原账号保留未读', async () => {
  const { methods, workspace } = await login()
  current = { ...current, body: '原账号未读' }; pages = [current]
  await methods.refresh(workspace.context)
  const oldDetail = await methods.detail(workspace.context, 1)
  await methods.logout()
  const original = vi.mocked(fetch).getMockImplementation()!
  vi.mocked(fetch).mockImplementation((url, init) => new URL(String(url)).pathname.endsWith('/user')
    ? Promise.resolve(new Response(JSON.stringify({ ...issue.user, id: issue.user.id + 1 }))) : original(url, init))
  await methods.connect({ ...connection, baseUrl: `${connection.baseUrl}/`, selectedRepositories: ['team/repo'] })
  const other = await methods.selectRepository('team/repo')
  expect(other.snapshot.localChanges?.items).toEqual({})
  await expect(methods.ackIssueChanges(workspace.context, 1, oldDetail.changeToken)).rejects.toHaveProperty('code', 'CANCELLED')
  await methods.logout(); vi.mocked(fetch).mockImplementation(original)
  await methods.connect({ ...connection, baseUrl: `${connection.baseUrl}/`, selectedRepositories: ['team/repo'] })
  const reopened = await methods.selectRepository('team/repo')
  expect(reopened.snapshot.localChanges?.items[issue.id].body).toBe(true)
})
