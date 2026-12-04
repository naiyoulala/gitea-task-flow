import { z } from 'zod'
import { ApiError, issueComparable } from '../api'
import { issueForm } from '../../shared/issueForm'
import { issueProjectIds } from '../../shared/issueProjects'
import { canManageComment, discussionTimeline } from '../../shared/timeline'
import type { Comment, Issue, IssueInput } from '../../shared/types'
import { upload, uploadFile, fileInput } from './attachments'
import { Toolbox, expectRevision, issueFields, repoField, paging, pageSchema, paginate, positive, recordSchema, revision, revisionField, savedSchema, doneSchema, RecoveryError } from './tools'

const fields = { title: z.string().trim().min(1).max(255).optional(), body: z.string().optional(),
  project: z.int().nonnegative().optional(), milestone: z.int().nonnegative().optional(), labels: z.array(positive).optional(),
  assignees: z.array(z.string().min(1)).optional(), dueDate: z.union([z.iso.date(), z.literal('')]).optional() }
const issueResult = (repo: string, record: Issue) => ({ record, revision: revision([repo, record.id, issueComparable(record)]) })
const commentResult = (repo: string, number: number, record: Comment) => ({ record, revision: revision([repo, number, record.id, record.body]) })
async function checkMetadata(box: Toolbox, repo: string, form: IssueInput, original?: Issue) {
  const data = await box.ops.issueWindowMetadata(box.context(repo))
  const old = issueForm(original)
  const previous = original ? issueProjectIds(original) : []
  const selected = Array.isArray(form.project) ? form.project : [form.project]
  if (selected.some(id => id && !previous.includes(id) && !data.projects.some(p => p.id === id && !p.is_closed))) throw new ApiError('VALIDATION', '项目无效或已关闭。')
  if (form.milestone && old.milestone !== form.milestone && !data.milestones.some(m => m.id === form.milestone && m.state === 'open')) throw new ApiError('VALIDATION', '里程碑无效或已关闭。')
  if (form.labels.some(id => !old.labels.includes(id) && !data.labels.some(l => l.id === id && !l.is_archived))) throw new ApiError('VALIDATION', '标签无效或已归档。')
  if (form.assignees.some(login => !old.assignees.includes(login) && !data.assignees.some(u => u.login === login))) throw new ApiError('VALIDATION', '负责人不属于此仓库的可指派人员。')
}
export function registerIssues(box: Toolbox) {
  async function detail(repo: string, number: number) {
    const result = await box.ops.detail(box.context(repo), number)
    if (result.issue.pull_request) throw new ApiError('NOT_FOUND', '目标不是工作内容。')
    return result
  }
  box.tool('issue_get', '读取工作内容正文、元数据、修改版本和已读凭据。评论与变更使用 timeline_list。', issueFields, z.looseObject({ record: recordSchema, revision: z.string(), changeToken: z.string().optional() }), 'read', async input => {
    const result = await detail(input.repo, input.number)
    return { ...issueResult(input.repo, result.issue), changeToken: result.changeToken }
  })
  box.tool('issue_create', '创建工作内容。可传 files，上传后将附件 Markdown 附加到正文。部分成功时使用返回的编号继续。', { ...repoField, ...fields, title: z.string().trim().min(1).max(255), files: z.array(uploadFile).max(32).optional() }, savedSchema, 'write', async input => {
    const { repo, files = [], ...patch } = input, ctx = box.context(repo)
    const form = { ...issueForm(), ...patch }
    await checkMetadata(box, repo, form)
    for (const file of files) fileInput(box, repo, file)
    let record = await box.ops.saveIssue(ctx, form)
    const attachments: Awaited<ReturnType<typeof upload>>[] = []
    try {
      for (const file of files) attachments.push(await upload(box, repo, record.number, file))
      if (attachments.length) {
        const body = [record.body, ...attachments.map(a => a.markdown)].filter(Boolean).join('\n\n')
        record = await box.ops.saveIssue(ctx, { ...issueForm(record), body }, record)
      }
      return { ...issueResult(repo, record), attachments }
    } catch (error) {
      throw new RecoveryError('工作内容已创建，请使用返回的编号核对附件及正文后继续。', { repo, number: record.number, attachments, cause: error instanceof ApiError ? error.code : 'INTERNAL', nextFileIndex: attachments.length })
    } finally { box.changed(repo, record.number) }
  })
  box.tool('issue_update', '更新指定字段。用 0 清空项目或里程碑、空数组清空标签或负责人、空字符串清空截止日期。', { ...issueFields, ...revisionField, ...fields }, savedSchema, 'write', async ({ repo, number, revision: expected, ...patch }) => {
    const { issue } = await detail(repo, number)
    expectRevision(expected, issueResult(repo, issue).revision)
    const form = { ...issueForm(issue), ...patch }
    await checkMetadata(box, repo, form, issue)
    try {
      const record = await box.ops.saveIssue(box.context(repo), form, issue)
      box.changed(repo, number)
      return issueResult(repo, record)
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'PARTIAL_SAVE') throw error
      box.changed(repo, number)
      throw new RecoveryError(error.message, { repo, number, completed: ['fields'], unconfirmed: ['labels'] })
    }
  })
  box.tool('issue_set_state', '关闭或重新打开工作内容。', { ...issueFields, ...revisionField, state: z.enum(['open', 'closed']) }, savedSchema, 'write', async input => {
    const { issue } = await detail(input.repo, input.number)
    expectRevision(input.revision, issueResult(input.repo, issue).revision)
    const record = await box.ops.setIssueState(box.context(input.repo), issue, input.state)
    box.changed(input.repo, input.number)
    return issueResult(input.repo, record)
  })
  box.tool('timeline_list', '按时间分页读取评论与业务变更。评论携带编辑和删除所需的 revision。', { ...issueFields, ...paging }, pageSchema, 'read', async input => {
    const result = await detail(input.repo, input.number)
    const items = discussionTimeline(result.comments, result.changes).map(entry => entry.kind === 'comment' ?
      { kind: entry.kind, ...commentResult(input.repo, input.number, entry.record) } : entry)
    return { ...paginate(items, input, [input.repo, input.number]), warning: result.timelineWarning }
  })
  box.tool('comment_create', '向工作内容发表 Markdown 评论。', { ...issueFields, body: z.string().min(1) }, savedSchema, 'write', async input => {
    await detail(input.repo, input.number)
    const comment = await box.ops.addComment(box.context(input.repo), input.number, input.body)
    box.changed(input.repo, input.number)
    return commentResult(input.repo, input.number, comment)
  })
  async function editable(repo: string, number: number, id: number, expected: string) {
    const ctx = box.context(repo)
    const [result, metadata] = await Promise.all([detail(repo, number), box.ops.issueWindowMetadata(ctx)])
    const comment = result.comments.find(c => c.id === id)
    if (!comment) throw new ApiError('NOT_FOUND', '评论不属于指定工作内容。')
    if (!canManageComment(metadata.commentAccess, comment)) throw new ApiError('FORBIDDEN', '没有管理这条评论的权限。')
    expectRevision(expected, commentResult(repo, number, comment).revision)
    return comment
  }
  const target = { ...issueFields, id: positive, ...revisionField }
  box.tool('comment_update', '编辑一条有权管理的评论。', { ...target, body: z.string().min(1) }, savedSchema, 'write', async input => {
    const original = await editable(input.repo, input.number, input.id, input.revision)
    const comment = await box.ops.editComment(box.context(input.repo), input.number, input.id, original.body, input.body)
    box.changed(input.repo, input.number)
    return commentResult(input.repo, input.number, comment)
  })
  box.tool('comment_delete', '永久删除指定评论。', target, doneSchema, 'destructive', async input => {
    const original = await editable(input.repo, input.number, input.id, input.revision)
    await box.ops.deleteComment(box.context(input.repo), input.number, input.id, original.body)
    box.changed(input.repo, input.number)
    return { done: true }
  })
}
