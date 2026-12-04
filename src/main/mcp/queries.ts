import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ApiError } from '../api'
import { dashboardGroups, buildTree, filterIssues } from '../../shared/tree'
import { issueProjectIds } from '../../shared/issueProjects'
import { searchSources } from '../../shared/issueSearch'
import { inIssueRange } from '../../shared/issueRange'
import { linkedIssueTarget } from '../../shared/issueWindow'
import { dashboardImageName } from '../../shared/dashboardExport'
import type { IssueFilter, DashboardData, Issue, TreeNode } from '../../shared/types'
import { Toolbox, pageSchema, recordSchema, paginate, paging, issueFields, repoField } from './tools'

const repos = z.array(z.string()).min(1).optional()
const changeSchema = z.object({ revision: z.int(), warning: z.string().optional(), items: z.record(z.string(),
  z.object({ kind: z.enum(['new', 'changed']), body: z.boolean(), comments: z.boolean() })) })
const ids = z.array(z.int().nonnegative()).optional().describe('0 表示未分配或无标签，按单个仓库筛选')
const filters = {
  repos, state: z.enum(['open', 'closed', 'all']).default('open'),
  range: z.object({ since: z.iso.datetime(), before: z.iso.datetime() }).optional().describe('更新时间 UTC 区间。已关闭及全部状态默认最近一个月'),
  search: z.string().optional(), searchMode: z.enum(['smart', 'contains', 'exact']).default('smart'),
  assignees: z.array(z.string()).default([]), onlyMine: z.boolean().default(false),
  projectIds: ids, milestoneIds: ids, labelIds: ids, deadline: z.enum(['dated', 'week', 'today', 'overdue']).optional()
}
type Query = z.output<z.ZodObject<typeof filters>>

async function load(box: Toolbox, input: Query) {
  const targets = box.targets(input.repos)
  if (targets.length > 1 && [input.projectIds, input.milestoneIds, input.labelIds].some(ids => ids?.length))
    throw new ApiError('VALIDATION', '项目、里程碑和标签 ID 属于仓库，请在 repos 中指定一个仓库。')
  if (input.range && Date.parse(input.range.since) > Date.parse(input.range.before)) throw new ApiError('VALIDATION', '更新时间范围无效。')
  const tree: TreeNode[] = [], entries: { repo: string; issue: Issue }[] = []
  const changes: DashboardData['changes'] = {}
  const view = 'mcp-' + randomUUID()
  const filter: IssueFilter = { ...input, search: input.search || '', assignees: input.onlyMine ? [box.env.identity.user.login] : input.assignees }
  for (const context of targets) {
    const snapshot = await box.ops.refresh(context, input.state, input.range, false, view)
    const candidates = filterIssues(snapshot.issues, { ...filter, search: '' }).filter(issue => !input.range || inIssueRange(issue.updated_at, input.range))
    const extra = new Map<number, string[]>()
    if (filter.search) {
      // Existing summary matches require no additional Gitea requests.
      const jobs = candidates.filter(issue => !filterIssues([issue], filter).length)
        .flatMap(issue => searchSources(issue).map(source => ({ number: issue.number, source })))
      let next = 0
      async function collect() {
        while (next < jobs.length) {
          const job = jobs[next++]
          const values = await box.ops.issueSearchFields(context, job.number, job.source)
          extra.set(job.number, [...extra.get(job.number) || [], ...values])
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, collect))
    }
    const fields = (issue: Issue) => extra.get(issue.number) || []
    const issues = filterIssues(candidates, filter, undefined, fields)
    for (const issue of issues) entries.push({ repo: context.repo, issue })
    const children = buildTree(context.repo, issues, snapshot.projects, snapshot.milestones, { ...filter, search: '' })
    function mark(nodes: TreeNode[]) { for (const node of nodes) { node.repo = context.repo; if (node.children) mark(node.children) } }
    mark(children)
    if (targets.length === 1) tree.push(...children)
    else tree.push({ kind: 'repository', key: 'repository:' + context.repo, repo: context.repo, projectId: 0, label: context.repo, count: issues.length, children })
    if (snapshot.localChanges) changes[context.repo] = snapshot.localChanges
  }
  return { entries, data: { tree, changes, syncedAt: new Date().toISOString() } }
}

export function registerQueries(box: Toolbox) {
  box.tool('workspace_get', '当前 Gitea 身份及本密钥授权的仓库。', {}, z.object({ user: recordSchema, baseUrl: z.string(), repos: z.array(z.string()) }), 'read',
    () => ({ user: box.env.identity.user, baseUrl: box.env.identity.baseUrl, repos: box.targets().map(c => c.repo) }))
  box.tool('repository_list', '列出当前授权仓库及 Gitea 权限。', paging, pageSchema, 'read',
    input => paginate(box.env.identity.repositories, input, box.env.scope))
  box.tool('workspace_refresh', '从 Gitea 完整同步选定仓库的工作内容和元数据。', { repos, state: filters.state, range: filters.range }, z.object({ syncedAt: z.string(), repositories: z.array(recordSchema) }), 'read', async input => {
    const repositories = []
    for (const context of box.targets(input.repos)) {
      const snapshot = await box.ops.refresh(context, input.state, input.range, false, randomUUID())
      repositories.push({ repo: context.repo, issues: snapshot.issues.length, projects: snapshot.projects.length, milestones: snapshot.milestones.length })
    }
    box.env.notify({ generation: box.env.identity.generation, repos: repositories.map(r => r.repo) })
    return { repositories, syncedAt: new Date().toISOString() }
  })
  for (const name of ['issue_list', 'issue_search']) {
    box.tool(name, '跨仓库筛选工作内容摘要；搜索覆盖编号、标题、正文、评论和附件名。', { ...filters, ...paging, search: name === 'issue_search' ? z.string().trim().min(1) : filters.search }, pageSchema, 'read', async input => {
      const { entries } = await load(box, input)
      const items = entries.map(({ repo, issue }) => {
        const projects = issueProjectIds(issue)
        return { repo, number: issue.number, title: issue.title, state: issue.state, project: projects[0] || 0, projects,
          milestone: issue.milestone?.id, labels: issue.labels, assignees: issue.assignees, dueDate: issue.due_date, updatedAt: issue.updated_at, url: issue.html_url }
      })
      return paginate(items, input, [box.env.scope, name, { ...input, cursor: undefined, limit: undefined }])
    })
  }
  box.tool('issue_preview', '预览工作内容。传授权范围内的 Gitea 链接，或传 repo 和 number。', { repo: z.string().optional(), number: issueFields.number.optional(), url: z.string().optional() },
    z.object({ title: z.string(), body: z.string(), html_url: z.string() }), 'read', async input => {
      const target = input.url ? linkedIssueTarget(input.url, box.env.identity.baseUrl, box.targets().map(c => c.repo), box.env.identity.generation) : undefined
      if (input.url && !target) throw new ApiError('FORBIDDEN', '链接不属于已授权仓库的工作内容。')
      const number = target?.number ?? input.number
      if (!number) throw new ApiError('VALIDATION', '请提供工作内容编号或链接。')
      return box.ops.issuePreview(box.context(target?.context.repo ?? input.repo ?? ''), number)
    })
  for (const name of ['tree_get', 'dashboard_get', 'dashboard_export_jpeg']) {
    const output = name === 'dashboard_export_jpeg' ? z.looseObject({ fileId: z.string(), repo: z.string(), size: z.int() }) : z.looseObject({ tree: z.array(recordSchema), syncedAt: z.string() })
    box.tool(name, name === 'dashboard_export_jpeg' ? '按筛选导出完整看板 JPEG；使用返回的 repo、fileId 和 file_read_chunk 下载。' : '按桌面目录分组和排序读取工作树或看板统计。', filters, output, 'read', async input => {
      const { data } = await load(box, input)
      if (name === 'tree_get') return { tree: data.tree, syncedAt: data.syncedAt }
      const { issues, openCount, projects, groups } = dashboardGroups(data.tree)
      if (name === 'dashboard_get') return { ...data, total: issues.length, open: openCount, closed: issues.length - openCount, projects: projects.length, milestoneGroups: groups.length }
      if (!issues.length) throw new ApiError('EMPTY', '当前筛选范围内没有可导出的工作内容。')
      const repos = box.targets(input.repos).map(context => context.repo)
      const repo = repos[0]
      const bytes = await box.env.render(data, box.env.signal)
      const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close() } })
      return { repo, ...await box.env.files.receive(box.env.scope, repo, dashboardImageName(), 'image/jpeg', bytes.length, stream, box.env.signal, repos) }
    })
  }
  box.tool('changes_list', '查询本人桌面的新增和变更标识。', repoField, changeSchema, 'read', async ({ repo }) => ({ ...await box.ops.issueChanges(box.context(repo)) }))
  box.tool('changes_ack', '显式确认已读，使用 issue_get 返回的 changeToken。', { ...issueFields, changeToken: z.string() }, changeSchema, 'write', async ({ repo, number, changeToken }) => {
    const changes = await box.ops.ackIssueChanges(box.context(repo), number, changeToken)
    box.changed(repo, number, true)
    return { ...changes }
  })
  box.tool('changes_reset', '同步全部授权仓库，清除本人桌面对应变更标识。', {}, z.object({ repos: z.array(z.string()) }), 'destructive', async () => {
    const targets = box.targets(), names = targets.map(c => c.repo)
    if (!targets.length) throw new ApiError('FORBIDDEN', '没有授权仓库。')
    await box.ops.resetIssueChanges(targets[0], names)
    box.env.notify({ generation: box.env.identity.generation, repos: names, marksOnly: true })
    return { repos: names }
  })
}
