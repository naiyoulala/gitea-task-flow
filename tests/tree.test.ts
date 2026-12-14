import { describe, expect, it } from 'vitest'
import { buildTree, dashboardGroups, filterIssues, projectOptions } from '../src/shared/tree'
import { issue, milestone, project, snapshot } from './fixtures'
const all = { state: 'all' as const, search: '', assignees: [] }
describe('显示空项目和空里程碑', () => {
  const empty = { ...project, id: 2, title: '空项目' }
  const unused = { ...milestone, id: 11, title: '待安排' }
  const projects = [project, empty, { ...project, id: 3, is_closed: true, title: '已关闭项目' }]
  const milestones = [milestone, unused, { ...milestone, id: 12, state: 'closed' as const, title: '历史' }]
  const filter = { ...all, showEmptyGroups: true, state: 'open' as const }
  it('每个项目显示同仓库全部未关闭里程碑，工作内容只计入所属项目', () => {
    const tree = buildTree('team/repo', [issue], projects, milestones, filter)
    expect(tree.map(p => [p.label, p.count])).toEqual([[project.title, 1], ['空项目', 0]])
    for (const p of tree) {
      expect(p.children?.map(m => m.milestoneId).sort()).toEqual([10, 11])
      expect(p.children?.find(m => m.milestoneId === 10)?.count).toBe(p.count)
      expect(p.children?.find(m => m.milestoneId === 11)).toMatchObject({ key: p.key + ':m:11', count: 0, children: [] })
    }
    expect(dashboardGroups(tree)).toEqual(dashboardGroups(buildTree('team/repo', [issue], projects, milestones, all)))
    expect(buildTree('team/repo', [], projects, milestones, { ...filter, state: 'closed' }))
      .toMatchObject([{ projectId: 3, children: [{ milestoneId: 12 }] }])
    const everything = buildTree('team/repo', [], projects, milestones, { ...filter, state: 'all' })
    expect(everything.map(p => p.children?.length)).toEqual([3, 3, 3])
  })
  it('保留实际关联但没有匹配工作的分组，项目和里程碑筛选不串组', () => {
    const linked = { ...issue, projects: [project, empty] }
    const selection = { ...filter, assignees: ['another'], milestoneIds: [10], projectIds: [2] }
    const tree = buildTree('team/repo', [linked], projects, milestones, selection)
    expect(tree).toMatchObject([{ projectId: 2, count: 0, children: [{ milestoneId: 10, count: 0, children: [] }] }])
    expect(buildTree('team/repo', [linked], projects, milestones, { ...selection, milestoneIds: [11] }))
      .toMatchObject([{ projectId: 2, count: 0, children: [{ milestoneId: 11, count: 0 }] }])
    expect(buildTree('team/repo', [linked], projects, milestones, { ...selection, showEmptyGroups: false })).toEqual([])
  })
  it('按名称搜索空分组，工作内容地址不带出无关分组，排除合并请求', () => {
    const items = [issue, { ...issue, project_id: 99, milestone: unused, pull_request: {} }]
    const tree = (search: string) => buildTree('team/repo', items, projects, milestones, { ...filter, search })
    expect(tree('空项目').map(p => p.projectId)).toEqual([2])
    expect(tree('待安排').map(p => p.projectId)).toEqual([1, 2])
    expect(tree('不匹配')).toEqual([])
    expect(buildTree('team/repo', items, projects, milestones, { ...filter, issueNumber: 1 }).map(p => p.projectId)).toEqual([1])
  })
  it('仓库无项目时保留未分配入口，已有项目时空里程碑不额外生成未分配项目', () => {
    const workspace = { context: { generation: 1, repo: 'team/repo' }, snapshot: { ...snapshot, projects, milestones } }
    expect(projectOptions([workspace], 'open').map(p => p.projectId)).toEqual([1, 2])
    expect(projectOptions([workspace]).map(p => p.projectId)).toEqual([1])
    expect(projectOptions([{ ...workspace, snapshot: { ...snapshot, issues: [], projects: [] } }], 'open')).toMatchObject([{ projectId: 0 }])
    expect(buildTree('team/repo', [], [], [unused], filter)).toMatchObject([{ projectId: 0, children: [{ milestoneId: 11 }] }])
  })
  it('未分配里程碑只出现在确有未分配工作的项目，已关闭里程碑不扩展到其他项目', () => {
    const items = [{ ...issue, milestone: null }, { ...issue, number: 2, milestone: milestones[2] }]
    const tree = buildTree('team/repo', items, projects, milestones, filter)
    expect(tree[0].children?.map(m => m.milestoneId).sort()).toEqual([0, 10, 11, 12])
    expect(tree[1].children?.map(m => m.milestoneId).sort()).toEqual([10, 11])
  })
})
describe('三级工作树', () => {
  it('28.4 的多项目工作可从每个项目找到，总数按工作内容去重', () => {
    const other = { ...project, id: 42, title: '组织项目' }
    const modern = { ...issue, project_id: undefined, projects: [project, other] }
    const issues = [modern, { ...modern, number: 2, projects: null }, { ...modern, number: 3, projects: [] }]
    const tree = buildTree('team/repo', issues, [project], [], all)
    expect(tree.map(p => [p.label, p.count])).toEqual([[project.title, 1], [other.title, 1], ['未分配项目', 2]])
    expect(dashboardGroups(tree).openCount).toBe(3)
    const options = projectOptions([{ context: { generation: 1, repo: 'team/repo' }, snapshot: { ...snapshot, issues } }])
    expect(options.map(p => p.title)).toEqual(tree.map(p => p.label))
    const closed = [{ ...modern, state: 'closed' as const }]
    const filter = { ...all, state: 'open' as const, closedMilestones: { 42: [milestone.id] } }
    expect(buildTree('team/repo', closed, [project], [], filter).map(p => p.projectId)).toEqual([42])
    expect(filterIssues(closed, { ...filter, projectIds: [1] })).toEqual([])
    expect(buildTree('team/repo', issues, [project], [], { ...all, projectIds: [42] }).map(p => p.projectId)).toEqual([42])
  })
  it('工作内容地址在各搜索模式下精确匹配编号，并保留其他筛选条件', () => {
    const url = 'https://gitea.test/team/repo/issues/1006'
    const target = { ...issue, number: 1006 }
    const items = [target, { ...issue, number: 10060, body: url }]
    for (const searchMode of ['smart', 'contains', 'exact'] as const) {
      const filter = { ...all, search: url, issueNumber: 1006, searchMode }
      expect(filterIssues(items, filter)).toEqual([target])
      expect(filterIssues(items, { ...filter, state: 'closed' })).toEqual([])
    }
  })
  it('按字段独立匹配缩写、连续片段和词内顺序跳字', () => {
    const item = { ...issue, number: 1001, title: 'system_exception_log', body: 'orders' }
    const search = (query: string) => filterIssues([item], { ...all, search: query }, undefined,
      () => ['测试网关连接', 'pumpSensorHistory.csv', 'system_user'])
    for (const q of ['SEL', 'exclog', 'syslog', 'emex', 'odr', '#101', '测关接', 'PSH']) expect(search(q)).toEqual([item])
    for (const q of ['sredro', 'sysu', '接关测', 'orders测', 'csvsystem', 'logorders']) expect(search(q)).toEqual([])
  })
  it('连续包含保留标点且字符相邻，精准匹配逐字段比较完整值', () => {
    const item = { ...issue, number: 1001, title: '修订计划', body: '验收标准' }
    for (const [query, smart, contains, exact] of [
      ['101', true, false, false], ['#1001', true, true, true],
      ['修计', true, false, false], ['计划', true, true, false], ['修订计划', true, true, true],
      ['rlt', true, false, false], ['run_log', true, true, false], ['RUN_LOG.TXT', true, true, true],
      ['#确认', true, true, true], ['#确', true, true, false], ['确认', true, true, false]
    ] as const) {
      const modes = (['smart', 'contains', 'exact'] as const).map(searchMode =>
        filterIssues([item], { ...all, search: query, searchMode }, undefined, () => ['run_log.txt', '#确认']).length === 1)
      expect(modes, query).toEqual([smart, contains, exact])
    }
  })
  it('按工作内容的截止日筛选，含未关闭的逾期项，清空后包含无日期项', () => {
    const today = '2026-12-31'
    const dates = [null, '2026-12-30', today, '2027-01-06', '2027-01-07', '0001-01-01', '2026-12-30']
    const issues = dates.map((due_date, index) => ({
      ...issue, number: index + 1, due_date, state: index === 6 ? 'closed' as const : 'open' as const
    }))
    expect(filterIssues(issues, all, today)).toHaveLength(7)
    for (const [deadline, expected] of [
      ['dated', [2, 3, 4, 5, 7]], ['week', [2, 3, 4]], ['today', [2, 3]], ['overdue', [2]]
    ] as const) {
      expect(filterIssues(issues, { ...all, deadline }, today).map(item => item.number)).toEqual(expected)
    }
  })
  it('多选同类条件取并集，不同条件取交集，空数组恢复全部且不重复计数', () => {
    const label = { id: 1, name: '标签一', color: '00ff00' }
    const other = { id: 2, login: 'reviewer' }
    const items = [
      { ...issue, labels: [label, { ...label, id: 2 }], assignees: [...issue.assignees!, other] },
      { ...issue, number: 2, project_id: 2, milestone: { ...milestone, id: 11 }, labels: [{ ...label, id: 2 }], assignees: [other] },
      { ...issue, number: 3, project_id: 0, milestone: null, labels: [], assignees: [other] },
      { ...issue, number: 4, project_id: 99, milestone: { ...milestone, id: 12 }, labels: [{ ...label, id: 3 }], assignees: null },
      { ...issue, number: 5, state: 'closed' as const, labels: [label] }
    ]
    expect(filterIssues(items, { ...all, projectIds: [1, 2] }).map(item => item.number)).toEqual([1, 2, 5])
    expect(filterIssues(items, { ...all, milestoneIds: [0, 10] }).map(item => item.number)).toEqual([1, 3, 5])
    expect(filterIssues(items, { ...all, labelIds: [0, 2] }).map(item => item.number)).toEqual([1, 2, 3])
    expect(filterIssues(items, { ...all, assignees: ['tester', 'reviewer'] }).map(item => item.number)).toEqual([1, 2, 3, 5])
    const filter = { ...all, state: 'open' as const, projectIds: [0, 1, 2], milestoneIds: [0, 10], labelIds: [0, 1], assignees: ['reviewer', 'tester'], search: '验收' }
    expect(filterIssues(items, filter).map(item => item.number)).toEqual([1, 3])
    expect(buildTree('team/repo', items, [project], [milestone], filter).reduce((sum, node) => sum + node.count, 0)).toBe(2)
    expect(filterIssues(items, { ...all, projectIds: [], milestoneIds: [], labelIds: [], assignees: [] })).toHaveLength(5)
  })
  it('里程碑按 ID 跨项目筛选，支持未分配和组合条件计数', () => {
    const items = [issue, { ...issue, number: 2, project_id: 2 }, { ...issue, number: 3, milestone: null }, { ...issue, number: 4, milestone: { ...milestone, id: 11, title: milestone.title } }, { ...issue, number: 5, state: 'closed' as const }]
    expect(filterIssues(items, { ...all, milestoneIds: [0] }).map(i => i.number)).toEqual([3])
    expect(filterIssues(items, { ...all, milestoneIds: [10], state: 'open' }).map(i => i.number)).toEqual([1, 2])
    const tree = buildTree('team/repo', items, [project], [milestone], { ...all, milestoneIds: [10], state: 'open', projectIds: [1], assignees: ['tester'], search: '验收' })
    expect(tree[0].count).toBe(1)
    expect(tree[0].children![0].count).toBe(1)
    expect(filterIssues(items, { ...all, milestoneIds: [] })).toHaveLength(5)
  })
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
    expect(filterIssues(issues, { ...all, state: 'open', assignees: ['tester'], search: '验收' })).toHaveLength(1)
    expect(filterIssues(issues, { ...all, search: '#2' })[0].number).toBe(2)
    expect(buildTree('team/repo', issues, [project], [milestone], { ...all, state: 'closed' })[0].count).toBe(1)
    expect(filterIssues(issues, { ...all, assignees: ['other'] })).toHaveLength(0)
  })
  it('里程碑按截止日期正序，无日期置后，同日工作内容按更新时间倒序', () => {
    const later = { ...milestone, id: 11, due_on: '2026-12-01T00:00:00Z' }
    const tree = buildTree('team/repo', [issue, { ...issue, id: 2, number: 2, milestone: null }, { ...issue, id: 3, number: 3, milestone: later }, { ...issue, id: 4, number: 4, updated_at: '2026-11-10T00:00:00Z' }], [project], [milestone, later], all)
    expect(tree[0].children!.map(m => m.milestoneId)).toEqual([10, 11, 0])
    expect(tree[0].children![0].children!.map(i => i.issueNumber)).toEqual([4, 1])
  })
  it('里程碑内按截止时间排序，同日按最近更新，无有效截止时间的按编号倒序置后', () => {
    const items = [null, '2026-12-09T23:00:00-08:00', '2026-11-30', '0001-01-01', '2026-11-30', '2026-02-30']
      .map((due_date, i) => ({ ...issue, number: i + 1, due_date, updated_at: `2026-11-0${6 - i}T00:00:00Z` }))
    const leaves = buildTree('team/repo', items, [project], [milestone], all)[0].children![0].children!
    expect(leaves.map(node => node.issueNumber)).toEqual([3, 5, 2, 6, 4, 1])
    expect(leaves.map(node => node.dueDate)).toEqual(['2026-11-30', '2026-11-30', '2026-12-09', '', '', ''])
  })
  it('没有截止日期时使用里程碑名称中的日期，未分配里程碑不着色', () => {
    const named = { ...milestone, due_on: '0001-01-01T00:00:00Z', title: '2026-11-06' }
    const tree = buildTree('team/repo', [{ ...issue, milestone: named }, { ...issue, number: 2, milestone: null }], [project], [named], all)
    expect(tree[0].children![0].dueDate).toBe('2026-11-06')
    expect(tree[0].children![1].dueDate).toBe('')
  })
  it('项目筛选支持未分配和未知项目，并与状态筛选共同计算数量', () => {
    const issues = [issue, { ...issue, number: 2, project_id: 0, milestone: null }, { ...issue, number: 3, project_id: 999 }, { ...issue, number: 4, project_id: 999, state: 'closed' as const }]
    expect(filterIssues(issues, { ...all, projectIds: [0] }).map(i => i.number)).toEqual([2])
    const tree = buildTree('team/repo', issues, [project], [milestone], { ...all, projectIds: [999], state: 'open' })
    expect(tree).toHaveLength(1)
    expect(tree[0].label).toBe('未知项目 #999')
    expect(tree[0].count).toBe(1)
    expect(filterIssues(issues, { ...all, projectIds: [] })).toHaveLength(4)
  })
  it('工作节点保留多位负责人和标签，并兼容未指派', () => {
    const labels = [{ id: 1, name: '待验收', color: '00ff00' }]
    const assignees = [...issue.assignees!, { id: 2, login: 'reviewer', full_name: '验收人' }]
    const tree = buildTree('team/repo', [{ ...issue, labels, assignees }, { ...issue, number: 2, assignees: null }], [project], [milestone], all)
    const leaves = tree[0].children![0].children!
    expect(leaves.find(i => i.issueNumber === 1)).toMatchObject({ labels, assignees })
    expect(leaves.find(i => i.issueNumber === 2)?.assignees).toEqual([])
  })
  it('标签按 ID 筛选，支持无标签、清空筛选及与其他条件组合计数', () => {
    const label = { id: 1, name: '待验收', color: '00ff00' }
    const issues = [
      { ...issue, labels: [label, { ...label, id: 2 }] },
      { ...issue, number: 2, project_id: 2, labels: [label] },
      { ...issue, number: 3, state: 'closed' as const, labels: [label] },
      { ...issue, number: 4, labels: [] },
      { ...issue, number: 5, labels: [{ ...label, id: 99 }] }
    ]
    expect(filterIssues(issues, { ...all, labelIds: [1] }).map(i => i.number)).toEqual([1, 2, 3])
    expect(filterIssues(issues, { ...all, labelIds: [0] }).map(i => i.number)).toEqual([4])
    expect(filterIssues(issues, { ...all, excludedLabelIds: [1, 99] }).map(i => i.number)).toEqual([4])
    expect(filterIssues(issues, { ...all, excludedLabelIds: [0] }).map(i => i.number)).toEqual([1, 2, 3, 5])
    expect(filterIssues(issues, { ...all, labelIds: [1, 99], excludedLabelIds: [2] }).map(i => i.number)).toEqual([2, 3, 5])
    expect(filterIssues(issues, { ...all, labelIds: [], excludedLabelIds: [] })).toHaveLength(5)
    const tree = buildTree('team/repo', issues, [project], [milestone], { ...all, labelIds: [1], state: 'open', projectIds: [1], assignees: ['tester'], search: '验收' })
    expect(tree).toHaveLength(1)
    expect(tree[0].count).toBe(1)
    expect(tree[0].children![0].count).toBe(1)
  })
})

it('目录遵循项目筛选顺序，工作内容更新和筛选不改变项目相对顺序', () => {
  const projects = [{ ...project, id: 2, title: 'Z' }, { ...project, id: 1, title: 'A' }]
  const issues = [
    { ...issue, project_id: 99, number: 1 },
    { ...issue, project_id: 1, number: 2 },
    { ...issue, project_id: 88, number: 3, updated_at: '2030-01-01T00:00:00Z' },
    { ...issue, project_id: 2, number: 4 },
    { ...issue, project_id: 0, number: 5 }
  ]
  expect(buildTree('team/repo', issues, projects, [], all).map(node => node.projectId)).toEqual([2, 1, 99, 88, 0])
  expect(buildTree('team/repo', issues, projects, [], { ...all, search: '#4' }).map(node => node.projectId)).toEqual([2])
})
