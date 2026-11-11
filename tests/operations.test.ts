import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOperations } from '../src/main/operations'
import { MemoryConfig } from '../src/web/memory-config'
import { connection, issue, milestone, project, repository } from './fixtures'
describe('登录时选择仓库并锁定会话', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async url => {
      const path = String(url)
      let data: unknown = repository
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
  afterEach(() => vi.unstubAllGlobals())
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
      if (String(url).endsWith('/issues/1/comments')) return new Response('[]')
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
