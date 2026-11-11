export interface ConnectionInput { baseUrl: string; username: string; password: string; remember: boolean }
export interface PublicConfig { baseUrl: string; username: string; remember: boolean; hasPassword: boolean; repository: string }
export interface User { id: number; login: string; full_name?: string }
export interface Repository { id: number; full_name: string; name: string; owner: User; archived: boolean; has_issues: boolean; permissions?: { admin: boolean; push: boolean; pull: boolean } }
export interface Project { id: number; title: string; description: string; is_closed: boolean }
export interface Milestone { id: number; title: string; description: string; state: 'open' | 'closed'; due_on: string | null }
export interface Label { id: number; name: string; color: string }
export interface Issue {
  id: number; number: number; title: string; body: string; state: 'open' | 'closed';
  project_id: number; milestone: Milestone | null; assignees: User[] | null; labels: Label[];
  user: User; created_at: string; updated_at: string; due_date: string | null;
  html_url: string; content_version?: number; pull_request?: unknown; comments: number; is_locked?: boolean
}
export interface Comment { id: number; body: string; user: User; created_at: string; updated_at: string }
export interface Snapshot { projects: Project[]; milestones: Milestone[]; issues: Issue[]; assignees: User[]; repository: Repository }
export interface IssueInput { title: string; body: string; project: number; milestone: number; assignees: string[]; dueDate: string }
export interface GroupInput { title: string; description: string; dueDate?: string }
export interface IssueFilter { state: 'open' | 'closed' | 'all'; search: string; assignee: string }
export interface TreeNode { key: string; kind: 'project' | 'milestone' | 'issue'; label: string; count: number; projectId: number; milestoneId?: number; issueNumber?: number; state?: string; children?: TreeNode[] }
export interface Fault { code: string; message: string; status?: number }
export type Result<T> = { ok: true; data: T } | { ok: false; error: Fault }
export interface Context { generation: number; repo: string }
export interface Workspace { context: Context; snapshot: Snapshot }
export interface TaskFlowApi {
  config(): Promise<Result<PublicConfig>>
  testConnection(input: ConnectionInput): Promise<Result<User>>
  connect(input?: ConnectionInput): Promise<Result<{ user: User; repositories: Repository[]; config: PublicConfig; warning?: string }>>
  logout(): Promise<Result<void>>
  selectRepository(repo: string): Promise<Result<Workspace>>
  refresh(context: Context): Promise<Result<Snapshot>>
  detail(context: Context, number: number): Promise<Result<{ issue: Issue; comments: Comment[] }>>
  saveIssue(context: Context, input: IssueInput, original?: Issue): Promise<Result<Issue>>
  setIssueState(context: Context, original: Issue, state: 'open' | 'closed'): Promise<Result<Issue>>
  addComment(context: Context, number: number, body: string): Promise<Result<Comment>>
  saveGroup(context: Context, kind: 'project' | 'milestone', input: GroupInput, original?: Project | Milestone): Promise<Result<Project | Milestone>>
  setGroupState(context: Context, kind: 'project' | 'milestone', original: Project | Milestone, closed: boolean): Promise<Result<Project | Milestone>>
  openExternal(url: string): Promise<Result<void>>
  setDirty(dirty: boolean): void
}
