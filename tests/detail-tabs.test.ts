import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useWorkspace } from '../src/renderer/src/store'
import { useDetailTabs } from '../src/renderer/src/useDetailTabs'
import { issue, snapshot } from './fixtures'

const alpha = { repo: 'team/alpha', generation: 1 }
const beta = { repo: 'team/beta', generation: 1 }
const result = (title: string) => ({ ok: true, data: { issue: { ...issue, title }, comments: [], changes: [] } })
beforeEach(() => {
  setActivePinia(createPinia())
  const memory = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => memory.get(key), setItem: (key: string, value: string) => memory.set(key, value) })
  vi.stubGlobal('window', { taskflow: { detail: vi.fn(async () => result('当前详情')) } })
  const store = useWorkspace()
  store.user = issue.user
  store.config = { baseUrl: 'https://example.test', username: 'tester', repository: alpha.repo, remember: false, hasPassword: false }
  for (const context of [alpha, beta]) store.workspaces[context.repo] = { context, snapshot: structuredClone(snapshot) }
  store.activate(alpha.repo)
})
afterEach(() => vi.unstubAllGlobals())

it('关闭仍在加载的跨仓库同号标签，保留固定页、滚动位置和草稿', async () => {
  const store = useWorkspace()
  const scroll = ref({ scrollTop: 0 } as HTMLElement)
  const view = useDetailTabs(scroll)
  view.fixed.value.target = { repo: alpha.repo, number: 1 }
  await view.show(view.fixed.value)
  view.fixed.value.draft = '未发表'
  scroll.value.scrollTop = 120
  let finish!: (value: unknown) => void
  window.taskflow.detail = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue(result('目录工作'))
  view.open({ context: beta, number: 1 })
  expect(store.context).toEqual(alpha)
  expect(store.detailContext).toEqual(beta)
  await view.remove(view.active.value)
  finish(result('迟到的详情'))
  await Promise.resolve()
  expect(store.issue?.title).toBe('目录工作')
  expect(view.active.value.draft).toBe('未发表')
  expect(scroll.value.scrollTop).toBe(120)
})

it('同一账号恢复标签顺序和活动页，忽略移出的仓库，隔离其他账号及草稿', async () => {
  const store = useWorkspace()
  const view = useDetailTabs(ref())
  await view.restore()
  view.fixed.value.target = { repo: alpha.repo, number: 1 }
  await view.show(view.fixed.value)
  view.open({ context: alpha, number: 1 })
  view.open({ context: beta, number: 1 })
  view.active.value.draft = '仅本次会话'
  view.reset()
  await view.restore()
  expect(view.tabs.value.map(item => item.target?.repo)).toEqual([alpha.repo, alpha.repo, beta.repo])
  expect(view.active.value.target?.repo).toBe(beta.repo)
  expect(view.active.value.draft).toBe('')
  view.reset()
  store.user = { id: 7, login: 'another' }
  await view.restore()
  expect(view.tabs.value).toHaveLength(1)
  expect(view.fixed.value.target).toBeUndefined()
  view.reset()
  store.user = issue.user
  delete store.workspaces[beta.repo]
  await view.restore()
  expect(view.tabs.value).toHaveLength(2)
  expect(view.active.value).toBe(view.fixed.value)
})

it('自动补全旧标签中已被筛选掉的工作标题，再次恢复直接显示', async () => {
  const view = useDetailTabs(ref())
  const key = 'gitea-task-flow.detail-tabs.' + JSON.stringify(['https://example.test', issue.user.id])
  localStorage.setItem(key, JSON.stringify({ independent: [{ repo: beta.repo, number: 841 }], active: 'directory' }))
  const preview = vi.fn().mockResolvedValue({ ok: true, data: { title: '已关闭的示例工作' } })
  window.taskflow.issuePreview = preview
  await view.restore()
  await vi.waitFor(() => expect(view.tabs.value[1].title).toBe('已关闭的示例工作'))
  expect(preview).toHaveBeenCalledWith(beta, 841)
  expect(window.taskflow.detail).not.toHaveBeenCalled()
  expect(view.active.value).toBe(view.fixed.value)
  view.reset()
  await view.restore()
  expect(view.tabs.value[1].title).toBe('已关闭的示例工作')
  expect(preview).toHaveBeenCalledTimes(1)
})

it('恢复固定标签，批量关闭保留固定页，取消固定后可关闭', async () => {
  const view = useDetailTabs(ref())
  await view.restore()
  view.open({ context: alpha, number: 2 })
  view.open({ context: beta, number: 1 })
  view.togglePin(view.active.value)
  expect(view.tabs.value[1].pinned).toBe(true)
  view.reset()
  await view.restore()
  expect(view.active.value).toBe(view.tabs.value[1])
  expect(view.active.value.pinned).toBe(true)
  await view.show(view.tabs.value[2])
  await view.removeUnpinned()
  expect(view.tabs.value).toHaveLength(2)
  expect(view.active.value.target?.repo).toBe(beta.repo)
  await view.remove(view.active.value)
  expect(view.tabs.value).toHaveLength(2)
  view.togglePin(view.active.value)
  await view.removeUnpinned()
  expect(view.tabs.value).toEqual([view.fixed.value])
})

it('组内移动保留活动页、草稿和滚动位置，重开后恢复新顺序', async () => {
  const view = useDetailTabs(ref())
  await view.restore()
  for (const context of [alpha, beta]) {
    view.open({ context, number: 1 })
    view.togglePin(view.active.value)
    view.open({ context, number: 2 })
  }
  const [preview, pinnedA, pinnedB, a, b] = view.tabs.value
  b.draft = '编辑中'
  b.scroll = 42
  vi.mocked(window.taskflow.detail).mockClear()
  view.moveTab(a, preview)
  view.moveTab(preview, a)
  view.moveTab(pinnedB, a)
  expect(view.tabs.value).toEqual([preview, pinnedA, pinnedB, a, b])
  view.moveTab(pinnedA, pinnedB)
  view.moveTab(b, a)
  const order = [preview, pinnedB, pinnedA, b, a].map(item => item.key)
  expect(view.tabs.value.map(item => item.key)).toEqual(order)
  expect(view.active.value).toBe(b)
  expect(view.active.value).toMatchObject({ draft: '编辑中', scroll: 42 })
  expect(window.taskflow.detail).not.toHaveBeenCalled()
  view.reset()
  await view.restore()
  expect(view.tabs.value.map(item => item.key)).toEqual(order)
  expect(view.active.value.key).toBe(b.key)
})
