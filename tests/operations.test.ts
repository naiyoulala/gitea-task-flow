import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOperations } from '../src/main/operations'
import { MemoryConfig } from '../src/web/memory-config'
import { connection, issue, milestone, project, repository } from './fixtures'
describe('登录时选择仓库并锁定会话', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async url => {
      const path = String(url)
      let data: unknown = repository
      if (path.endsWith('/repos/team/other')) data = { ...repository, id: 2, full_name: 'team/other' }
      if (path.endsWith('/user')) data = issue.user
      else if (path.includes('/user/repos')) data = [repository, { ...repository, id: 2, full_name: 'team/other' }]
      else if (path.includes('/projects')) data = [project]
      else if (path.includes('/milestones')) data = [milestone]
      else if (path.includes('/issues')) data = [issue]
      else if (path.includes('/assignees')) data = [issue.user]
      else if (path.includes('/labels')) data = []
      return new Response(JSON.stringify(data), { headers: { 'x-total-count': String(Array.isArray(data) ? data.length : 1) } })
    }))
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
  it('预览只读取当前工作内容或评论所属的附件，并在下载前校验大小', async () => {
    const { methods } = createOperations(new MemoryConfig(), async () => {})
    await methods.connect({ ...connection, selectedRepositories: ['team/repo', 'team/other'] })
    const { context } = await methods.selectRepository('team/repo')
    const uuid = '00000000-0000-4000-8000-000000000001'
    const asset = { uuid, name: '清单.PDF', size: 8 }
    const calls = vi.mocked(fetch).mockClear().mockImplementation(async input => {
      const path = new URL(String(input)).pathname
      if (path.endsWith('/attachments/' + uuid)) return new Response('%PDF-1.7')
      const data = path.endsWith('/team/repo/issues/1/comments') ? [{ id: 1, assets: [asset] }] : []
      return Response.json(data, { headers: { 'x-total-count': String(data.length) } })
    })
    await expect(methods.previewIssueAttachment({ ...context, repo: 'team/other' }, 1, uuid)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(methods.previewIssueAttachment(context, 2, uuid)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const result = await methods.previewIssueAttachment(context, 1, uuid)
    expect(result.name).toBe(asset.name)
    expect(new TextDecoder().decode(result.bytes)).toBe('%PDF-1.7')
    asset.size = 65 * 1024 * 1024
    await expect(methods.previewIssueAttachment(context, 1, uuid)).rejects.toThrow('64 MiB')
    expect(calls.mock.calls.filter(([input]) => new URL(String(input)).pathname.endsWith('/attachments/' + uuid))).toHaveLength(1)
  })
  it('账号切换后即使旧附件传输完成也不返回文件内容', async () => {
    const { methods } = createOperations(new MemoryConfig(), async () => {})
    await methods.connect({ ...connection, repository: 'team/repo' })
    const { context } = await methods.selectRepository('team/repo')
    const uuid = '00000000-0000-4000-8000-000000000002'
    let start!: () => void, finish!: () => void
    const started = new Promise<void>(resolve => { start = resolve })
    const transfer = new Promise<void>(resolve => { finish = resolve })
    const previous = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const path = new URL(String(url)).pathname
      if (path.endsWith('/assets')) return Response.json([{ uuid, name: '文档.pdf', size: 8 }])
      if (path.endsWith('/attachments/' + uuid)) {
        start()
        await transfer
        return new Response('%PDF-1.7')
      }
      return previous(url, init)
    })
    const pending = methods.previewIssueAttachment(context, 1, uuid)
    await started
    await methods.logout()
    await methods.connect({ ...connection, username: 'second', repository: 'team/repo' })
    finish()
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' })
  })
  it('搜索读取所有评论页和附件名，拒绝越界仓库和非业务路径', async () => {
    const { methods } = createOperations(new MemoryConfig(), async () => {})
    await methods.connect({ ...connection, repository: 'team/repo' })
    const { context } = await methods.selectRepository('team/repo')
    const calls = vi.mocked(fetch).mockClear().mockImplementation(async input => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/assets')) return Response.json([{ name: '正文附件.txt' }])
      const page = Number(url.searchParams.get('page'))
      return Response.json([{ id: page, body: `评论${page}`, assets: [{ name: `附件${page}.txt` }] }], { headers: { 'x-total-count': '2' } })
    })
    expect(await methods.issueSearchFields(context, 1, 'comments')).toEqual(['评论1', '附件1.txt', '评论2', '附件2.txt'])
    expect(await methods.issueSearchFields(context, 1, 'attachments')).toEqual(['正文附件.txt'])
    await expect(methods.issueSearchFields({ ...context, repo: 'team/other' }, 1, 'comments')).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(() => methods.issueSearchFields(context, -1, 'attachments')).toThrow()
    await expect(methods.issueSearchFields(context, 1, 'unknown' as 'attachments')).rejects.toMatchObject({ code: 'VALIDATION' })
    expect(calls).toHaveBeenCalledTimes(3)
  })
  it('筛选切换复用分组数据，手动刷新、过期和分组写入重新加载', async () => {
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const { methods } = createOperations(new MemoryConfig(), async () => {})
    await methods.connect({ ...connection, repository: 'team/repo' })
    const { context } = await methods.selectRepository('team/repo')
    const queries = () => vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url)).pathname)
    vi.mocked(fetch).mockClear()
    await methods.refresh(context, 'closed', undefined, true)
    expect(queries()).toEqual(['/api/v1/repos/team/repo/issues'])
    vi.mocked(fetch).mockClear()
    await methods.refresh(context, 'closed')
    expect(queries()).toContain('/api/v1/repos/team/repo/milestones')
    now += 31000
    vi.mocked(fetch).mockClear()
    await methods.refresh(context, 'all', undefined, true)
    expect(queries()).toContain('/api/v1/repos/team/repo/projects')
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(milestone)))
    await methods.saveGroup(context, 'milestone', { title: '新阶段', description: '' })
    vi.mocked(fetch).mockClear()
    await methods.refresh(context, 'open', undefined, true)
    expect(queries()).toContain('/api/v1/repos/team/repo/milestones')
  })
  it('分组缓存按仓库隔离，退出登录清空，不向另一个仓库复用', async () => {
    const { methods } = createOperations(new MemoryConfig(), async () => {})
    await methods.connect({ ...connection, selectedRepositories: ['team/repo', 'team/other'] })
    const { context } = await methods.selectRepository('team/repo')
    vi.mocked(fetch).mockClear()
    await methods.refresh({ ...context, repo: 'team/other' }, 'all', undefined, true)
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/team/other/projects'))).toBe(true)
    await methods.logout()
    await expect(methods.refresh(context, 'all', undefined, true)).rejects.toMatchObject({ code: 'CANCELLED' })
    await methods.connect({ ...connection, selectedRepositories: ['team/repo', 'team/other'] })
    const workspace = await methods.selectRepository('team/other')
    vi.mocked(fetch).mockClear()
    await methods.refresh({ ...workspace.context, repo: 'team/repo' }, 'all', undefined, true)
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/team/repo/projects'))).toBe(true)
  })
  it('多仓库上下文可共存，未选仓库被拒绝，退出后全部失效', async () => {
    const { methods } = createOperations(new MemoryConfig(), async () => {})
    const login = await methods.connect({ ...connection, selectedRepositories: ['team/repo', 'team/other'] })
    expect(login.config.selectedRepositories).toEqual(['team/repo', 'team/other'])
    const a = await methods.selectRepository('team/repo'), b = await methods.selectRepository('team/other')
    await expect(methods.refresh(a.context)).resolves.toHaveProperty('issues')
    await expect(methods.refresh(b.context)).resolves.toHaveProperty('issues')
    await expect(methods.selectRepository('team/unknown')).rejects.toMatchObject({ code: 'REPO_LOCKED' })
    await methods.logout()
    await expect(methods.refresh(a.context)).rejects.toMatchObject({ code: 'CANCELLED' })
    await expect(methods.refresh(b.context)).rejects.toMatchObject({ code: 'CANCELLED' })
  })
  it('验证账号获取仓库列表，不进入工作区；缺少或无效仓库不能登录', async () => {
    const config = new MemoryConfig(), { methods } = createOperations(config, async () => {})
    expect((await methods.testConnection(connection)).repositories).toHaveLength(2)
    expect(config.public().hasPassword).toBe(false)
    await expect(methods.connect(connection)).rejects.toMatchObject({ code: 'VALIDATION' })
    await expect(methods.connect({ ...connection, repository: 'team/unknown' })).rejects.toMatchObject({ code: 'VALIDATION' })
  })
  it('进入后只能访问选定仓库，刷新可恢复会话；退出后才能换仓库', async () => {
    const { methods } = createOperations(new MemoryConfig(), async () => {})
    const login = await methods.connect({ ...connection, repository: 'team/repo' })
    expect(login.config.repository).toBe('team/repo')
    const workspace = await methods.selectRepository('team/repo')
    expect((await methods.connect()).config.repository).toBe('team/repo')
    await expect(methods.selectRepository('team/other')).rejects.toMatchObject({ code: 'REPO_LOCKED' })
    await expect(methods.connect({ ...connection, repository: 'team/other' })).rejects.toMatchObject({ code: 'REPO_LOCKED' })
    expect((await methods.refresh(workspace.context)).issues).toHaveLength(1)
    await methods.logout()
    await expect(methods.refresh(workspace.context)).rejects.toMatchObject({ code: 'CANCELLED' })
    expect((await methods.connect({ ...connection, repository: 'team/other' })).config.repository).toBe('team/other')
    expect((await methods.selectRepository('team/other')).context.repo).toBe('team/other')
  })
  it('新进程从保存的仓库恢复，已失去权限时阻止自动进入', async () => {
    const config = new MemoryConfig(); await config.save(connection); await config.select('team/repo')
    expect((await createOperations(config, async () => {}).methods.connect()).config.repository).toBe('team/repo')
    await config.select('team/deleted')
    await expect(createOperations(config, async () => {}).methods.connect()).rejects.toMatchObject({ code: 'VALIDATION' })
  })
  it('新状态查询取消旧快照请求，迟到响应被拒绝，详情请求仍可用', async () => {
    const { methods } = createOperations(new MemoryConfig(), async () => {})
    await methods.connect({ ...connection, repository: 'team/repo' })
    const { context } = await methods.selectRepository('team/repo')
    const originalFetch = vi.mocked(fetch).getMockImplementation()!
    let finish!: () => void, signal: AbortSignal | null | undefined
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      if (String(url).includes('/issues?state=closed')) {
        signal = options?.signal
        return new Promise(resolve => { finish = () => resolve(new Response(JSON.stringify([{ ...issue, state: 'closed' }]), { headers: { 'x-total-count': '1' } })) })
      }
      if (String(url).endsWith('/issues/1')) return new Response(JSON.stringify(issue))
      if (/\/issues\/1\/(comments|timeline)\?/.test(String(url))) return new Response('[]')
      return originalFetch(url, options)
    })
    const old = methods.refresh(context, 'closed')
    const rejected = expect(old).rejects.toMatchObject({ code: 'CANCELLED' })
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    expect((await methods.refresh(context, 'open')).issues[0].state).toBe('open')
    expect(signal?.aborted).toBe(true)
    expect((await methods.detail(context, 1)).issue.number).toBe(1)
    finish(); await rejected
  })
})
