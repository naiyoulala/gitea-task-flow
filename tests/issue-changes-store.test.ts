import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useWorkspace } from '../src/renderer/src/store'
import { issue, snapshot } from './fixtures'
import type { IssueChanges } from '../src/shared/types'

const context = { generation: 1, repo: 'team/repo' }
const changed: IssueChanges = { revision: 2, items: { [issue.id]: { kind: 'changed', body: true, comments: false } } }
const detail = { issue, comments: [], changes: [], changeToken: 'receipt' }
beforeEach(() => setActivePinia(createPinia()))
afterEach(() => vi.unstubAllGlobals())
const ready = () => {
  const store = useWorkspace()
  store.context = context; store.snapshot = structuredClone(snapshot); store.localChanges[context.repo] = structuredClone(changed)
  return store
}
it('自动详情加载不清除，主动查看在详情展示后确认', async () => {
  const ack = vi.fn(async () => {
    expect(store.issue?.id).toBe(issue.id); expect(store.detailLoading).toBe(false)
    return { ok: true, data: { revision: 3, items: {} } }
  })
  vi.stubGlobal('window', { taskflow: { detail: vi.fn().mockResolvedValue({ ok: true, data: detail }), ackIssueChanges: ack } })
  const store = ready()
  await store.selectIssue(1)
  expect(ack).not.toHaveBeenCalled(); expect(store.localChanges[context.repo]).toEqual(changed)
  await store.selectIssue(1, true)
  expect(ack).toHaveBeenCalledWith(context, 1, 'receipt')
  expect(store.localChanges[context.repo].items).toEqual({})
})
it('详情失败、迟到或切到分组不发送已读确认', async () => {
  const ack = vi.fn()
  let finish!: (value: unknown) => void
  const load = vi.fn().mockResolvedValueOnce({ ok: false, error: { code: 'NETWORK', message: '断线' } }).mockImplementation(() => new Promise(resolve => { finish = resolve }))
  vi.stubGlobal('window', { taskflow: { detail: load, ackIssueChanges: ack } })
  const store = ready()
  await expect(store.selectIssue(1, true)).rejects.toThrow('断线')
  const pending = store.selectIssue(1, true); store.clearDetail()
  finish({ ok: true, data: detail }); await pending
  expect(ack).not.toHaveBeenCalled(); expect(store.localChanges[context.repo]).toEqual(changed)
})
it('确认失败不影响详情，显示警告并保留标记', async () => {
  vi.stubGlobal('window', { taskflow: { detail: vi.fn().mockResolvedValue({ ok: true, data: detail }), ackIssueChanges: vi.fn().mockResolvedValue({ ok: false, error: { code: 'NETWORK', message: '断线' } }) } })
  const store = ready()
  await store.selectIssue(1, true)
  expect(store.issue?.id).toBe(issue.id); expect(store.changeWarning).toContain('无法确认')
  expect(store.localChanges[context.repo]).toEqual(changed)
})
it('迟到的确认响应不覆盖更新的变更记录', async () => {
  let finish!: (value: unknown) => void
  const ack = vi.fn(() => new Promise(resolve => { finish = resolve }))
  const latest: IssueChanges = { revision: 5, items: { [issue.id]: { kind: 'changed', body: false, comments: true } } }
  vi.stubGlobal('window', { taskflow: { detail: vi.fn().mockResolvedValue({ ok: true, data: detail }), ackIssueChanges: ack, refresh: vi.fn().mockResolvedValue({ ok: true, data: { ...snapshot, localChanges: latest } }) } })
  const store = ready()
  const pending = store.selectIssue(1, true)
  await vi.waitFor(() => expect(ack).toHaveBeenCalled())
  await store.refresh()
  finish({ ok: true, data: { revision: 3, items: {} } }); await pending
  expect(store.localChanges[context.repo]).toEqual(latest)
})
it('迟到列表不恢复已读标记；退出后忽略旧确认响应', async () => {
  const ack = vi.fn().mockResolvedValueOnce({ ok: true, data: { revision: 3, items: {} } })
  let finish!: (value: unknown) => void
  ack.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  vi.stubGlobal('window', { taskflow: { detail: vi.fn().mockResolvedValue({ ok: true, data: detail }), ackIssueChanges: ack, refresh: vi.fn().mockResolvedValue({ ok: true, data: { ...snapshot, localChanges: changed } }) } })
  const store = ready()
  await store.selectIssue(1, true); await store.refresh()
  expect(store.localChanges[context.repo].items).toEqual({})
  const pending = store.selectIssue(1, true)
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  store.clear(); finish({ ok: true, data: changed }); await pending
  expect(store.localChanges).toEqual({})
})

it('一键清理替换最新未关闭列表并清除标记，保留当前详情', async () => {
  const latest = { ...snapshot, issues: [{ ...issue, body: '最新正文' }], localChanges: { revision: 3, items: {} } }
  const resetIssueChanges = vi.fn().mockResolvedValue({ ok: true, data: [{ context, snapshot: latest }] })
  vi.stubGlobal('window', { taskflow: { resetIssueChanges } })
  const store = ready(); store.issue = structuredClone(issue)
  await store.resetIssueChanges()
  expect(resetIssueChanges).toHaveBeenCalledWith(context)
  expect(store.snapshot?.issues[0].body).toBe('最新正文')
  expect(store.localChanges[context.repo].items).toEqual({})
  expect(store.issue).toEqual(issue); expect(store.busy).toBe(false)
})

it('历史状态下一键清理保持筛选范围和列表，只同步变更标记', async () => {
  const historical = { ...snapshot, issues: [{ ...issue, state: 'closed' }] }
  vi.stubGlobal('window', { taskflow: {
    refresh: vi.fn().mockResolvedValue({ ok: true, data: historical }),
    resetIssueChanges: vi.fn().mockResolvedValue({ ok: true, data: [{ context, snapshot: { ...snapshot, localChanges: { revision: 3, items: {} } } }] })
  } })
  const store = ready()
  await store.refresh('closed')
  const range = { ...store.issueRange }
  await store.resetIssueChanges()
  expect(store.issueState).toBe('closed'); expect(store.issueRange).toEqual(range)
  expect(store.snapshot?.issues[0].state).toBe('closed')
  expect(store.localChanges[context.repo].items).toEqual({})
})

it('清理失败保留原始列表及标记，禁止重复提交', async () => {
  let finish!: (value: unknown) => void
  const resetIssueChanges = vi.fn(() => new Promise(resolve => { finish = resolve }))
  vi.stubGlobal('window', { taskflow: { resetIssueChanges } })
  const store = ready(), pending = store.resetIssueChanges()
  await expect(store.resetIssueChanges()).rejects.toThrow('请等待')
  expect(resetIssueChanges).toHaveBeenCalledTimes(1)
  finish({ ok: false, error: { code: 'NETWORK', message: '网络失败' } })
  await expect(pending).rejects.toThrow('网络失败')
  expect(store.snapshot).toEqual(snapshot); expect(store.localChanges[context.repo]).toEqual(changed)
  expect(store.busy).toBe(false)
})

it('清理结果在退出之后迟到时不恢复旧工作区', async () => {
  let finish!: (value: unknown) => void
  vi.stubGlobal('window', { taskflow: { resetIssueChanges: vi.fn(() => new Promise(resolve => { finish = resolve })) } })
  const store = ready(), pending = store.resetIssueChanges()
  const rejected = expect(pending).rejects.toThrow('当前工作区已切换')
  store.clear()
  finish({ ok: true, data: [{ context, snapshot: { ...snapshot, localChanges: { revision: 3, items: {} } } }] })
  await rejected
  expect(store.context).toBeUndefined(); expect(store.snapshot).toBeUndefined()
  expect(store.localChanges).toEqual({}); expect(store.workspaces).toEqual({}); expect(store.busy).toBe(false)
})

it('跨仓库部分刷新失败保留已发现标记及失败仓库旧标记', async () => {
  const other = { generation: 1, repo: 'team/other' }
  vi.stubGlobal('window', { taskflow: { refresh: vi.fn()
    .mockResolvedValueOnce({ ok: true, data: { ...snapshot, localChanges: changed } })
    .mockResolvedValueOnce({ ok: false, error: { code: 'NETWORK', message: '第二仓库断线' } }) } })
  const store = ready()
  store.workspaces = { [context.repo]: { context, snapshot: structuredClone(snapshot) }, [other.repo]: { context: other, snapshot: structuredClone(snapshot) } }
  store.localChanges[context.repo] = { revision: 1, items: {} }
  store.localChanges[other.repo] = structuredClone(changed)
  await expect(store.refresh()).rejects.toThrow('第二仓库断线')
  expect(store.localChanges[context.repo]).toEqual(changed)
  expect(store.localChanges[other.repo]).toEqual(changed)
  expect(store.stale).toBe(true); expect(store.snapshot).toEqual(snapshot)
})

it('清理成功但持久化失败时保留警告，不显示成已保存', async () => {
  const localChanges = { revision: 3, items: {}, warning: '无法保存本地变更记录' }
  vi.stubGlobal('window', { taskflow: { resetIssueChanges: vi.fn().mockResolvedValue({ ok: true, data: [{ context, snapshot: { ...snapshot, localChanges } }] }) } })
  const store = ready()
  await store.resetIssueChanges()
  expect(store.localChanges[context.repo].items).toEqual({})
  expect(store.changeWarning).toContain('无法保存')
})

it('本人操作后读取最新标记，持久化警告不会作为提交失败抛出', async () => {
  const localChanges = { revision: 3, items: {}, warning: '无法保存本地变更记录' }
  vi.stubGlobal('window', { taskflow: { issueChanges: vi.fn().mockResolvedValueOnce({ ok: true, data: localChanges }).mockResolvedValueOnce({ ok: false, error: { code: 'NETWORK', message: '断线' } }) } })
  const store = ready()
  await store.syncIssueChanges(context)
  expect(store.localChanges[context.repo].items).toEqual({})
  expect(store.changeWarning).toContain('无法保存')
  await expect(store.syncIssueChanges(context)).resolves.toBeUndefined()
  expect(store.changeWarning).toContain('操作已成功')
})

it('本人操作后的本地记录响应在退出后迟到，不污染新会话', async () => {
  let finish!: (value: unknown) => void
  vi.stubGlobal('window', { taskflow: { issueChanges: vi.fn(() => new Promise(resolve => { finish = resolve })) } })
  const store = ready(), pending = store.syncIssueChanges(context)
  store.clear(); finish({ ok: true, data: changed }); await pending
  expect(store.localChanges).toEqual({}); expect(store.changeWarning).toBe('')
})
