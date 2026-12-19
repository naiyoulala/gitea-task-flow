import { createPinia, setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { orderDirectory, readIssueOrders, reorderIssues, type IssueRanks } from '../src/renderer/src/issueOrder'
import { useWorkspace } from '../src/renderer/src/store'
import { buildTree } from '../src/shared/tree'
import type { TreeNode } from '../src/shared/types'
import { issue, milestone, project, snapshot } from './fixtures'

const repo = 'team/repo'
const items = [1, 2, 3, 4, 5].map(number => ({
  ...issue, number, id: 100 + number, due_date: number === 1 ? '2026-11-15' : number === 3 ? '2026-11-22' : null
}))
const tree = buildTree(repo, items, [project], [milestone], { state: 'open', assignees: [], search: '' })
const full = { ...snapshot, issues: items }
const group = tree[0].children![0]
const numbers = (rows: TreeNode[]) => rows.map(row => row.issueNumber)
const sorted = (ranks?: IssueRanks) => orderDirectory(tree, () => ranks)[0].children![0].children!

afterEach(() => vi.unstubAllGlobals())

it('默认按截止时间正序，未设截止时间按编号倒序，跨日期拖动不改变看板', () => {
  const rows = sorted()
  expect(numbers(rows)).toEqual([1, 3, 5, 4, 2])
  const ranks = reorderIssues(rows, undefined, 4, 0, full)
  expect(numbers(sorted(ranks))).toEqual([2, 1, 3, 5, 4])
  const restored = reorderIssues(sorted(ranks), ranks, 0, 4, full)
  expect(numbers(sorted(restored))).toEqual([1, 3, 5, 4, 2])
  expect(numbers(group.children!)).toEqual([1, 3, 5, 4, 2])
})

it('保留旧的本地顺序，未调整项和新增项按截止日期及编号排入默认位置', () => {
  const ranks = { 5: 4, 4: 5 }
  expect(numbers(sorted(ranks))).toEqual([1, 3, 4, 5, 2])
  const refreshed = buildTree(repo, [...items, { ...issue, number: 6, due_date: null }, { ...issue, number: 7, due_date: '2026-11-10' }],
    [project], [milestone], { state: 'open', assignees: [], search: '' })
  expect(numbers(orderDirectory(refreshed, () => ranks)[0].children![0].children!)).toEqual([7, 1, 3, 6, 4, 5, 2])
})

it('筛选后仅对可见工作重新排序，保留隐藏工作的位置', () => {
  const ranks = reorderIssues(sorted(), undefined, 4, 0, full)
  const visible = sorted(ranks).filter(node => [1, 4, 2].includes(node.issueNumber!))
  const changed = reorderIssues(visible, ranks, 0, 2, full)
  expect(numbers(sorted(changed))).toEqual([1, 4, 3, 5, 2])
  const filtered = { ...group, children: group.children!.filter(row => [1, 4, 2].includes(row.issueNumber!)) }
  expect(numbers(orderDirectory([filtered], () => changed)[0].children!)).toEqual([1, 4, 2])
})

it('部分工作已手动排序，筛选后扩大拖动范围仍保留隐藏项的位置', () => {
  const ranks = reorderIssues(sorted(), undefined, 1, 0, full)
  expect(numbers(sorted(ranks))).toEqual([3, 1, 5, 4, 2])
  const visible = sorted(ranks).filter(row => row.issueNumber !== 1)
  const changed = reorderIssues(visible, ranks, 3, 0, full)
  expect(numbers(sorted(changed))).toEqual([2, 1, 3, 5, 4])
})

it('重启按服务、用户、仓库、项目和里程碑隔离顺序，刷新及清除筛选保留排序，恢复默认只影响当前组', async () => {
  const saved = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key)
  })
  const other = 'team/other'
  const selectRepository = async (name: string) => ({ ok: true, data: {
    context: { repo: name, generation: 1 }, snapshot: { ...snapshot, repository: { ...snapshot.repository, full_name: name } }
  } })
  vi.stubGlobal('window', { taskflow: { selectRepository, refresh: async () => ({ ok: true, data: snapshot }) } })
  async function start(id = 1, baseUrl = 'https://git.test', repos = [repo]) {
    setActivePinia(createPinia())
    const store = useWorkspace()
    store.user = { id, login: 'test' }
    store.config = { baseUrl, username: 'test', remember: true, hasPassword: true, repository: repos[0], selectedRepositories: repos }
    await store.select(repos[0])
    return store
  }
  const store = await start()
  const ranks = reorderIssues(sorted(), undefined, 1, 3, full)
  store.setIssueOrder(group, ranks)
  const unassigned = { ...group, key: repo + ':p:0:m:0', projectId: 0, milestoneId: 0 }
  expect(store.issueRanks(unassigned)).toBeUndefined()
  store.setIssueOrder(unassigned, { 1: 2, 2: 1 })
  await store.clearFilters()
  await store.refresh()
  expect(store.issueRanks(group)).toEqual(ranks)
  store.clear()
  expect(store.issueRanks(group)).toBeUndefined()
  expect((await start(2)).issueRanks(group)).toBeUndefined()
  expect((await start(1, 'https://other.test')).issueRanks(group)).toBeUndefined()
  const restored = await start(1, undefined, [other, repo])
  const marked = { ...group, repo }
  expect(restored.issueRanks(marked)).toEqual(ranks)
  expect(restored.issueRanks({ ...group, repo: other, key: group.key.replace(repo, other) })).toBeUndefined()
  restored.setIssueOrder(marked)
  const reset = await start()
  expect(reset.issueRanks(group)).toBeUndefined()
  expect(reset.issueRanks(unassigned)).toEqual({ 1: 2, 2: 1 })
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota') })
  expect(() => reset.setIssueOrder(group, ranks)).toThrow('无法保存到本机')
  expect(reset.issueRanks(group)).toEqual(ranks)
})

it('损坏或重复的排序数据不会覆盖默认顺序', () => {
  for (const text of ['{', 'null', ...[{ 1: 2 }, { 1: 2, 2: 2 }, [2, 1], { 1: '2', 2: 1 }].map(value => JSON.stringify({ [group.key]: value }))]) {
    vi.stubGlobal('localStorage', { getItem: () => text })
    expect(readIssueOrders('test')).toEqual({})
  }
})
