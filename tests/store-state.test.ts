import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useWorkspace } from '../src/renderer/src/store'
import { issue, snapshot } from './fixtures'
import type { Result, Snapshot } from '../src/shared/types'
const context = { generation: 1, repo: 'team/repo' }
beforeEach(() => setActivePinia(createPinia()))
afterEach(() => vi.unstubAllGlobals())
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
  expect(refresh).toHaveBeenLastCalledWith(context, 'closed')
})
