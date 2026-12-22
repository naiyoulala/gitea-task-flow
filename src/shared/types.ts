export type MotionPreference = 'on' | 'off' | 'system'
export interface ConnectionInput { baseUrl: string; username: string; password: string; remember: boolean; repository?: string; selectedRepositories?: string[] }
export interface PublicConfig { baseUrl: string; username: string; remember: boolean; hasPassword: boolean; repository: string; selectedRepositories?: string[]; clipboardMonitoring?: boolean }
export interface User { id: number; login: string; full_name?: string; avatar_url?: string }
export interface Repository { id: number; full_name: string; name: string; owner: User; archived: boolean; has_issues: boolean; permissions?: { admin: boolean; push: boolean; pull: boolean } }
export interface Project { id: number; title: string; description: string; is_closed: boolean }
export interface Milestone { id: number; title: string; description: string; state: 'open' | 'closed'; due_on: string | null }
export interface Label { id: number; name: string; color: string; description?: string; is_archived?: boolean; exclusive?: boolean }
export interface LabelInput { name: string; color: string; description: string; isArchived: boolean }
export interface Issue {
  id: number; number: number; title: string; body: string; state: 'open' | 'closed';
  project_id?: number; projects?: Project[] | null; milestone: Milestone | null; assignees: User[] | null; labels: Label[];
  user: User; created_at: string; updated_at: string; due_date: string | null;
  html_url: string; content_version?: number; pull_request?: unknown; comments: number; is_locked?: boolean; assets?: Attachment[]
}
export interface Comment { id: number; body: string; user: User; created_at: string; updated_at: string; assets?: Attachment[] }
export type IssueSearchSource = 'comments' | 'attachments'
export interface TimelineEvent {
  id: number; type: string; body: string; user: User | null; created_at: string; updated_at: string
  old_project_id?: number; project_id?: number; old_milestone?: Milestone | null; milestone?: Milestone | null
  assignee?: User | null; assignee_team?: { name: string } | null; removed_assignee?: boolean
  label?: Label | null; old_title?: string; new_title?: string
}
export interface IssueChange { kind: 'new' | 'changed'; body: boolean; comments: boolean }
export interface IssueChanges { revision: number; items: Record<string, IssueChange>; warning?: string }
export interface IssueDetail { issue: Issue; comments: Comment[]; changes: TimelineEvent[]; timelineWarning?: string; changeToken?: string }
export interface CommentAccess { viewerId: number; canWriteIssues: boolean }
export interface Snapshot { projects: Project[]; milestones: Milestone[]; issues: Issue[]; assignees: User[]; labels: Label[]; repository: Repository; commentAccess?: CommentAccess; localChanges?: IssueChanges }
export interface IssueInput { title: string; body: string; project: number | number[]; milestone: number; assignees: string[]; labels: number[]; dueDate?: string }
export interface GroupInput { title: string; description: string; dueDate?: string }
export type IssueState = 'open' | 'closed' | 'all'
export interface IssueDateRange { since: string; before: string }
export type DeadlineFilter = 'dated' | 'week' | 'today' | 'overdue'
export type IssueSearchMode = 'smart' | 'contains' | 'exact'
export type ClosedMilestones = Record<number, number[]>
export interface IssueFilter { state: IssueState; search: string; searchMode?: IssueSearchMode; issueNumber?: number; assignees: string[]; projectIds?: number[]; labelIds?: number[]; excludedLabelIds?: number[]; milestoneIds?: number[]; deadline?: DeadlineFilter; closedMilestones?: ClosedMilestones }
export interface TreeNode { key: string; repo?: string; kind: 'repository' | 'project' | 'milestone' | 'issue'; label: string; count: number; projectId: number; milestoneId?: number; dueDate?: string; issueNumber?: number; issueId?: number; state?: string; assignees?: User[]; labels?: Label[]; children?: TreeNode[] }
export interface AttachmentUpload { name: string; mimeType: string; base64: string }
export type ImageUpload = AttachmentUpload
export interface Attachment { id: number; uuid: string; name: string; size: number; type?: string; browser_download_url: string }
export interface Fault { code: string; message: string; status?: number }
export type Result<T> = { ok: true; data: T } | { ok: false; error: Fault }
export interface Context { generation: number; repo: string }
export interface Workspace { context: Context; snapshot: Snapshot }
export interface McpStatus {
  address: string; port: number; endpoint?: string; error?: string; interfaces: { address: string; name: string }[]
  login?: string; repos: string[]; hasKey: boolean
}
export interface McpChangeNotice { generation: number; repos: string[]; number?: number; marksOnly?: boolean }
export interface DashboardData { tree: TreeNode[]; syncedAt: string; changes: Record<string, IssueChanges> }
export interface TaskFlowApi {
  mcp?: {
    status(): Promise<Result<McpStatus>>
    listen(address?: string, port?: number): Promise<Result<McpStatus>>
    issueKey(): Promise<Result<string>>
    copyConfig(format: 'codex' | 'json'): Promise<Result<void>>
    revoke(): Promise<Result<void>>
    onChange(listener: (event: McpChangeNotice) => void): () => void
  }
  openIssueWindow(context: Context, number: number): Promise<Result<void>>
  onClipboardIssue(listener: (target: import('./issueWindow').IssueWindowTarget) => void): () => void
  setClipboardMonitoring(enabled: boolean): Promise<Result<void>>
  issuePreview(context: Context, number: number): Promise<Result<Pick<Issue, 'title' | 'body' | 'html_url'>>>
  issueWindowMetadata(context: Context): Promise<Result<Omit<Snapshot, 'issues'>>>
  saveDashboardImage(dataUrl: string): Promise<Result<boolean>>
  saveDashboardMarkdown(markdown: string): Promise<Result<boolean>>
  setZoom(percent: number): Promise<Result<void>>
  config(): Promise<Result<PublicConfig>>
  testConnection(input: ConnectionInput): Promise<Result<{ user: User; repositories: Repository[] }>>
  connect(input?: ConnectionInput): Promise<Result<{ user: User; repositories: Repository[]; config: PublicConfig; warning?: string }>>
  logout(): Promise<Result<void>>
  selectRepository(repo: string, state?: IssueState, range?: IssueDateRange): Promise<Result<Workspace>>
  refresh(context: Context, state?: IssueState, range?: IssueDateRange, issuesOnly?: boolean): Promise<Result<Snapshot>>
  detail(context: Context, number: number): Promise<Result<IssueDetail>>
  issueSearchFields(context: Context, number: number, source: IssueSearchSource): Promise<Result<string[]>>
  closedMilestoneIssues(context: Context, milestone: number): Promise<Result<Issue[]>>
  ackIssueChanges(context: Context, number: number, token: string): Promise<Result<IssueChanges>>
  issueChanges(context: Context): Promise<Result<IssueChanges>>
  resetIssueChanges(context: Context): Promise<Result<Workspace[]>>
  saveIssue(context: Context, input: IssueInput, original?: Issue): Promise<Result<Issue>>
  setIssueState(context: Context, original: Issue, state: 'open' | 'closed'): Promise<Result<Issue>>
  addComment(context: Context, number: number, body: string): Promise<Result<Comment>>
  editComment(context: Context, number: number, id: number, original: string, body: string): Promise<Result<Comment>>
  deleteComment(context: Context, number: number, id: number, original: string): Promise<Result<void>>
  uploadIssueImage(context: Context, number: number, image: ImageUpload): Promise<Result<Attachment>>
  uploadIssueAttachment(context: Context, number: number, file: AttachmentUpload): Promise<Result<Attachment>>
  uploadCommentAttachment(context: Context, number: number, id: number, original: string, file: AttachmentUpload): Promise<Result<Attachment>>
  deleteAttachment(context: Context, number: number, id: number, commentId?: number): Promise<Result<void>>
  issueImage(context: Context, number: number, uuid: string): Promise<Result<string>>
  previewIssueAttachment(context: Context, number: number, uuid: string): Promise<Result<import('./attachmentPreview').AttachmentContent>>
  /** Desktop capability. Web opens attachments through the browser. */
  saveIssueAttachment(context: Context, number: number, uuid: string, suggestedName: string): Promise<Result<boolean | 'download'>>
  saveGroup(context: Context, kind: 'project' | 'milestone', input: GroupInput, original?: Project | Milestone): Promise<Result<Project | Milestone>>
  saveLabel(context: Context, input: LabelInput, original?: Label): Promise<Result<Label>>
  setGroupState(context: Context, kind: 'project' | 'milestone', original: Project | Milestone, closed: boolean): Promise<Result<Project | Milestone>>
  openExternal(url: string): Promise<Result<void>>
  copyIssueLink(url: string): Promise<Result<void>>
  copyMcpReference(reference: import('./mcpReference').McpReference): Promise<Result<void>>
  setDirty(dirty: boolean): void
}
