import { z } from 'zod'
import { fridayMilestone } from '../../shared/milestones'
import { calendarDate } from '../../shared/dates'
import { assigneeSearchKeys, matchesAssignee } from '../../shared/assigneeSearch'
import { ApiError } from '../api'
import type { Label, Milestone, Project } from '../../shared/types'
import { Toolbox, pageSchema, paging, repoField, revisionField, positive, revision, expectRevision, paginate, savedSchema } from './tools'

function saved<T extends Project | Milestone | Label>(repo: string, kind: string, record: T) {
  const fields = 'name' in record ? [record.name, record.color, record.description || '', !!record.is_archived] :
    [record.title, record.description, 'is_closed' in record ? record.is_closed : record.state, 'due_on' in record ? record.due_on : null]
  return { record, revision: revision([repo, kind, record.id, ...fields]) }
}
const idFields = { ...repoField, id: positive }
const title = z.string().trim().min(1).max(255)
const state = z.enum(['open', 'closed'])
const date = z.union([z.iso.date(), z.literal('')])
const color = z.string().regex(/^#?[a-f\d]{6}$/i)

export function registerCatalog(box: Toolbox) {
  const metadata = (repo: string) => box.ops.issueWindowMetadata(box.context(repo))
  for (const kind of ['project', 'milestone', 'label'] as const) {
    async function records(repo: string) {
      const data = await metadata(repo)
      return kind === 'project' ? data.projects : kind === 'milestone' ? data.milestones : data.labels
    }
    async function get(repo: string, id: number) {
      const row = (await records(repo)).find(row => row.id === id)
      if (!row) throw new ApiError('NOT_FOUND', '当前仓库找不到这条记录。')
      return saved(repo, kind, row)
    }
    box.tool(kind + '_list', '列出仓库的全部配置记录，包括空分组、已关闭或归档的记录。', { ...repoField, ...paging }, pageSchema, 'read', async input => {
      const rows = await records(input.repo)
      return paginate(rows.map(row => saved(input.repo, kind, row)), input, [input.repo, kind])
    })
    box.tool(kind + '_get', '读取单条配置及修改所需的 revision。', idFields, savedSchema, 'read', ({ repo, id }) => get(repo, id))
    if (kind === 'label') {
      box.tool('label_create', '新建仓库标签。', { ...repoField, name: title, color, description: z.string().default('') }, savedSchema, 'write', async input => {
        const record = await box.ops.saveLabel(box.context(input.repo), { ...input, isArchived: false })
        box.changed(input.repo)
        return saved(input.repo, kind, record)
      })
      async function updateLabel(input: { repo: string; id: number; revision: string; name?: string; color?: string; description?: string; archived?: boolean }) {
        const current = await get(input.repo, input.id)
        expectRevision(input.revision, current.revision)
        const label = current.record as Label
        const record = await box.ops.saveLabel(box.context(input.repo), { name: input.name ?? label.name, color: input.color ?? label.color,
          description: input.description ?? label.description ?? '', isArchived: input.archived ?? !!label.is_archived }, label)
        box.changed(input.repo)
        return saved(input.repo, kind, record)
      }
      box.tool('label_update', '编辑标签名称、颜色和描述。', { ...idFields, ...revisionField, name: title.optional(), color: color.optional(), description: z.string().optional() }, savedSchema, 'write', updateLabel)
      box.tool('label_set_archived', '归档或恢复标签。', { ...idFields, ...revisionField, archived: z.boolean() }, savedSchema, 'write', updateLabel)
      continue
    }
    if (kind === 'project') {
      box.tool('project_create', '新建项目。', { ...repoField, title, description: z.string().default('') }, savedSchema, 'write', async input => {
        const record = await box.ops.saveGroup(box.context(input.repo), kind, input)
        box.changed(input.repo)
        return saved(input.repo, kind, record)
      })
    } else {
      box.tool('milestone_create', '按周五日期创建周里程碑，截止日期自动设为周日。', { ...repoField, friday: z.iso.date() }, savedSchema, 'write', async input => {
        const group = fridayMilestone(input.friday)
        if (!group) throw new ApiError('VALIDATION', '请选择有效的周五日期。')
        const record = await box.ops.saveGroup(box.context(input.repo), kind, group)
        box.changed(input.repo)
        return saved(input.repo, kind, record)
      })
    }
    box.tool(kind + '_update', '局部更新名称、描述；里程碑可修改或清空截止日期。', { ...idFields, ...revisionField, title: title.optional(), description: z.string().optional(), ...(kind === 'milestone' ? { dueDate: date.optional() } : {}) }, savedSchema, 'write', async input => {
      const current = await get(input.repo, input.id)
      expectRevision(input.revision, current.revision)
      const group = current.record as Project | Milestone
      const record = await box.ops.saveGroup(box.context(input.repo), kind, { title: input.title ?? group.title, description: input.description ?? group.description,
        dueDate: typeof input.dueDate === 'string' ? input.dueDate : 'due_on' in group ? calendarDate(group.due_on) : undefined }, group)
      box.changed(input.repo)
      return saved(input.repo, kind, record)
    })
    box.tool(kind + '_set_state', '关闭或重新打开分组，保留其中工作内容的状态。', { ...idFields, ...revisionField, state }, savedSchema, 'write', async input => {
      const current = await get(input.repo, input.id)
      expectRevision(input.revision, current.revision)
      const record = await box.ops.setGroupState(box.context(input.repo), kind, current.record as Project | Milestone, input.state === 'closed')
      box.changed(input.repo)
      return saved(input.repo, kind, record)
    })
  }
  box.tool('assignee_list', '按姓名、登录名或拼音搜索可指派人员。', { ...repoField, ...paging, search: z.string().default('') }, pageSchema, 'read', async input => {
    const rows = (await metadata(input.repo)).assignees.filter(user => matchesAssignee(assigneeSearchKeys(user), input.search))
    return paginate(rows, input, [input.repo, input.search])
  })
}
