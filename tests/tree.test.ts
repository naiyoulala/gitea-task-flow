import { describe, expect, it } from 'vitest'
import { buildTree, filterIssues } from '../src/shared/tree'
import { issue, milestone, project } from './fixtures'
const all = { state: 'all' as const, search: '', assignee: '' }
describe('三级工作树', () => {
  it('同一个里程碑跨项目展示，节点标识唯一且不重复工作内容', () => {
    const tree = buildTree('team/repo', [issue, { ...issue, id: 101, number: 2, project_id: 2 }], [project, { ...project, id: 2, title: '另一个项目' }], [milestone], all)
    expect(tree).toHaveLength(2)
    expect(new Set(tree.map(p => p.children![0].key)).size).toBe(2)
    expect(tree.reduce((sum, p) => sum + p.count, 0)).toBe(2)
    expect(tree.every(p => p.children![0].children![0].kind === 'issue')).toBe(true)
  })
  it('保留未分配和未知项目，隐藏空项目，排除合并请求', () => {
    const tree = buildTree('team/repo', [{ ...issue, project_id: 0, milestone: null }, { ...issue, id: 2, number: 2, project_id: 999 }, { ...issue, id: 3, number: 3, pull_request: {} }], [project], [], all)
    expect(tree.map(p => p.label)).toEqual(['未知项目 #999', '未分配项目'])
    expect(tree[1].children![0].label).toBe('未分配里程碑')
    expect(tree.flatMap(p => p.children!.flatMap(m => m.children!))).toHaveLength(2)
  })
  it('按状态、负责人、编号和正文筛选并计算数量', () => {
    const issues = [issue, { ...issue, id: 2, number: 2, state: 'closed' as const, assignees: null }]
    expect(filterIssues(issues, { ...all, state: 'open', assignee: 'tester', search: '验收' })).toHaveLength(1)
    expect(filterIssues(issues, { ...all, search: '#2' })[0].number).toBe(2)
    expect(buildTree('team/repo', issues, [project], [milestone], { ...all, state: 'closed' })[0].count).toBe(1)
    expect(filterIssues(issues, { ...all, assignee: 'other' })).toHaveLength(0)
  })
  it('里程碑按截止日期倒序，无日期置后；工作内容按更新时间倒序', () => {
    const later = { ...milestone, id: 11, due_on: '2026-12-01T00:00:00Z' }
    const tree = buildTree('team/repo', [issue, { ...issue, id: 2, number: 2, milestone: null }, { ...issue, id: 3, number: 3, milestone: later }, { ...issue, id: 4, number: 4, updated_at: '2026-11-10T00:00:00Z' }], [project], [milestone, later], all)
    expect(tree[0].children!.map(m => m.milestoneId)).toEqual([11, 10, 0])
    expect(tree[0].children![1].children!.map(i => i.issueNumber)).toEqual([4, 1])
  })
})
