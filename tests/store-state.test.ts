import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { useWorkspace } from '../src/renderer/src/store'
import { issue, snapshot } from './fixtures'
import type { Result, Snapshot } from '../src/shared/types'
const context = { generation: 1, repo: 'team/repo' }
beforeEach(() => setActivePinia(createPinia()))
afterEach(() => vi.unstubAllGlobals())
it('重启按账号及仓库组合恢复全部筛选，加载失败和退出都保留上次成功的条件', async () => {
  const saved = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) })
  const selectRepository = vi.fn(async (repo: string) => ({ ok: true, data: { context: { ...context, repo }, snapshot } }))
  const refresh = vi.fn().mockResolvedValue({ ok: true, data: snapshot })
  vi.stubGlobal('window', { taskflow: { selectRepository, refresh } })
  const names = [context.repo, 'team/other']
  async function start(id = 1, repos = names) {
    setActivePinia(createPinia())
    const store = useWorkspace()
    store.user = { id, login: 'test' }
    store.config = { baseUrl: 'https://git.test', username: 'test', remember: true, hasPassword: true, repository: repos[0], selectedRepositories: repos }
    await store.select(repos[0])
    return store
  }
  const initial = await start()
  const defaults = JSON.parse(JSON.stringify(initial.filters))
  const filters = { search: '#123', searchMode: 'exact', projectKeys: ['team/repo:p:1'], milestoneKeys: ['team/repo:10'],
    labelKeys: ['team/repo:1'], excludedLabelKeys: ['team/other:1'], assignees: ['test'], onlyMine: true, showEmptyGroups: true, deadline: 'today' }
  const range = { since: '2026-11-01T00:00:00.000Z', before: '2026-11-30T23:59:59.999Z' }
  Object.assign(initial.filters, filters)
  await initial.refresh('closed', range)
  initial.clear()
  const restored = await start(1, [...names].reverse())
  expect(restored.filters).toEqual(filters)
  expect(restored.issueRange).toEqual(range)
  expect(selectRepository).toHaveBeenLastCalledWith(context.repo, 'closed', range)
  expect((await start(2)).filters.search).toBe('')
  expect((await start(1, [context.repo])).filters.search).toBe('')
  refresh.mockResolvedValueOnce({ ok: false, error: { code: 'NETWORK', message: '断线' } })
  await expect(restored.clearFilters()).rejects.toThrow('断线')
  expect(restored.filters).toEqual(filters)
  await restored.clearFilters()
  await nextTick()
  const cleared = await start()
  expect(cleared.issueState).toBe('open')
  expect(JSON.parse(JSON.stringify(cleared.filters))).toEqual(defaults)
})
it('加载里程碑已关闭工作失败时保留原状态，退出后忽略迟到结果', async () => {
  const closed = { ...issue, id: 101, number: 2, state: 'closed' as const }
  let finish!: (value: Result<typeof closed[]>) => void
  const load = vi.fn().mockResolvedValueOnce({ ok: false, error: { code: 'NETWORK', message: '断线' } })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const setItem = vi.fn()
  vi.stubGlobal('localStorage', { setItem })
  vi.stubGlobal('window', { taskflow: { closedMilestoneIssues: load } })
  const store = useWorkspace()
  const workspace = { context, snapshot: structuredClone(snapshot) }
  store.workspaces = { [context.repo]: workspace }
  store.activate(context.repo)
  const toggle = () => store.toggleClosedMilestone(context.repo, issue.project_id!, issue.milestone!.id)
  await expect(toggle()).rejects.toThrow('断线')
  expect(store.closedMilestones).toEqual({})
  const pending = toggle()
  store.clear()
  finish({ ok: true, data: [closed] })
  await pending
  expect(workspace.snapshot.issues).toHaveLength(1)
  expect(store.closedMilestones).toEqual({})
  expect(setItem).not.toHaveBeenCalled()
})
it('多仓库同编号工作隔离，刷新中断保留整组快照，退出清空', async () => {
  const a = structuredClone(snapshot), b = structuredClone(snapshot)
  b.repository.full_name = 'team/other'; b.issues[0].title = '仓库 B'
  const refresh = vi.fn().mockResolvedValueOnce({ ok: true, data: { ...a, issues: [] } }).mockResolvedValueOnce({ ok: false, error: { code: 'NETWORK', message: '断线' } })
  vi.stubGlobal('window', { taskflow: { refresh } })
  const store = useWorkspace()
  store.workspaces = { 'team/repo': { context, snapshot: a }, 'team/other': { context: { ...context, repo: 'team/other' }, snapshot: b } }
  store.activate('team/other'); store.acceptIssue({ ...issue, title: 'B 修改' })
  expect(store.workspaces['team/repo'].snapshot.issues[0].title).toBe(issue.title)
  expect(store.workspaces['team/other'].snapshot.issues[0].title).toBe('B 修改')
  await expect(store.refresh()).rejects.toThrow('断线')
  expect(store.workspaces['team/repo'].snapshot.issues).toHaveLength(1)
  expect(store.workspaces['team/other'].snapshot.issues[0].title).toBe('B 修改')
  store.clear(); expect(store.workspaces).toEqual({})
})
it('快速切换状态，迟到的旧响应不会覆盖新结果或提前结束加载', async () => {
  const pending: Array<(value: Result<Snapshot>) => void> = []
  const refresh = vi.fn(() => new Promise<Result<Snapshot>>(resolve => pending.push(resolve)))
  vi.stubGlobal('window', { taskflow: { refresh } })
  const store = useWorkspace(); store.context = context; store.snapshot = structuredClone(snapshot)
  const old = store.refresh('closed'), latest = store.refresh('all')
  pending[0]({ ok: true, data: { ...snapshot, issues: [{ ...issue, state: 'closed' }] } }); await old
  expect(store.busy).toBe(true); expect(store.issueState).toBe('all')
  expect(store.snapshot?.issues[0].state).toBe('open')
  pending[1]({ ok: true, data: snapshot }); await latest
  expect(store.busy).toBe(false); expect(store.issueState).toBe('all')
  const slow = store.refresh('closed'), fast = store.refresh('open')
  pending[3]({ ok: true, data: snapshot }); await fast
  pending[2]({ ok: true, data: { ...snapshot, issues: [{ ...issue, state: 'closed' }] } }); await slow
  expect(store.issueState).toBe('open'); expect(store.snapshot?.issues[0].state).toBe('open')
})
it('切换失败保留最后完整快照，筛选回退到对应状态', async () => {
  vi.stubGlobal('window', { taskflow: { refresh: vi.fn().mockResolvedValue({ ok: false, error: { code: 'NETWORK', message: '断线' } }) } })
  const store = useWorkspace(); store.context = context; store.snapshot = structuredClone(snapshot)
  await expect(store.refresh('closed')).rejects.toThrow('断线')
  expect(store.issueState).toBe('open'); expect(store.snapshot?.issues).toEqual(snapshot.issues)
  expect(store.stale).toBe(true); expect(store.busy).toBe(false)
})
it('写入后刷新沿用已选状态，关闭后移除列表但保留详情', async () => {
  const refresh = vi.fn().mockResolvedValue({ ok: true, data: { ...snapshot, issues: [] } })
  vi.stubGlobal('window', { taskflow: { refresh } })
  const store = useWorkspace(); store.context = context; store.snapshot = structuredClone(snapshot)
  store.acceptIssue({ ...issue, state: 'closed' })
  expect(store.snapshot?.issues).toHaveLength(0); expect(store.issue?.state).toBe('closed')
  await store.refresh('closed'); await store.refresh()
  expect(refresh).toHaveBeenLastCalledWith(context, 'closed', store.issueRange, false)
})

it('日期切换按整组提交，失败回退范围，忽略迟到响应', async () => {
  const pending: Array<(value: Result<Snapshot>) => void> = []
  const refresh = vi.fn(() => new Promise<Result<Snapshot>>(resolve => pending.push(resolve)))
  vi.stubGlobal('window', { taskflow: { refresh } })
  const store = useWorkspace(); store.context = context; store.snapshot = structuredClone(snapshot)
  const a = { since: '2026-10-01T00:00:00.000Z', before: '2026-11-12T23:59:59.999Z' }
  const b = { ...a, since: '2026-09-01T00:00:00.000Z' }
  const first = store.refresh('all', a)
  pending[0]({ ok: true, data: snapshot }); await first
  const slow = store.refresh('closed', b), fast = store.refresh('all', a)
  pending[2]({ ok: true, data: snapshot }); await fast
  pending[1]({ ok: true, data: { ...snapshot, issues: [] } }); await slow
  expect(store.issueRange).toEqual(a); expect(store.snapshot?.issues).toHaveLength(1)
  const failure = store.refresh('closed', b)
  pending[3]({ ok: false, error: { code: 'NETWORK', message: '断线' } })
  await expect(failure).rejects.toThrow('断线')
  expect(store.issueState).toBe('all'); expect(store.issueRange).toEqual(a)
  const open = store.refresh('open')
  expect(refresh).toHaveBeenLastCalledWith(context, 'open', undefined, true)
  pending[4]({ ok: true, data: snapshot }); await open
})
it('多仓库刷新使用相同日期范围，历史范围外的写入不混入列表', async () => {
  const refresh = vi.fn().mockResolvedValue({ ok: true, data: { ...snapshot, issues: [] } })
  vi.stubGlobal('window', { taskflow: { refresh } })
  const store = useWorkspace()
  store.workspaces = { 'team/repo': { context, snapshot: structuredClone(snapshot) }, 'team/other': { context: { ...context, repo: 'team/other' }, snapshot: structuredClone(snapshot) } }
  store.activate('team/repo')
  const range = { since: '2026-01-01T00:00:00.000Z', before: '2026-02-01T23:59:59.999Z' }
  await store.refresh('all', range)
  expect(refresh.mock.calls.map(call => call[2])).toEqual([range, range])
  store.acceptIssue({ ...issue, updated_at: '2026-11-12T00:00:00Z' })
  expect(store.snapshot?.issues).toHaveLength(0); expect(store.issue).toBeDefined()
})
