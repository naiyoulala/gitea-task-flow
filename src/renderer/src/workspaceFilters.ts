import type { DeadlineFilter, IssueDateRange, IssueSearchMode, IssueState } from '../../shared/types'
import { recentIssueRange } from '../../shared/issueRange'

export function defaultFilters() {
  return {
    search: '', searchMode: 'smart' as IssueSearchMode, onlyMine: false, showEmptyGroups: false, deadline: undefined as DeadlineFilter | undefined,
    assignees: [] as string[], projectKeys: [] as string[], milestoneKeys: [] as string[],
    labelKeys: [] as string[], excludedLabelKeys: [] as string[]
  }
}

export function readWorkspaceFilters(key?: string) {
  const filters = defaultFilters()
  const scope: { state: IssueState; range: IssueDateRange } = { state: 'open', range: recentIssueRange() }
  if (key) {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || 'null')
      if (!saved) {
        const mode = localStorage.getItem('gitea-task-flow.search-match-mode')
        if (mode === 'contains' || mode === 'exact') filters.searchMode = mode
        filters.onlyMine = localStorage.getItem('gitea-task-flow.only-mine') === 'true'
      } else {
        if (typeof saved.search === 'string') filters.search = saved.search
        if (saved.searchMode === 'contains' || saved.searchMode === 'exact') filters.searchMode = saved.searchMode
        filters.onlyMine = saved.onlyMine === true
        filters.showEmptyGroups = saved.showEmptyGroups === true
        if (['dated', 'week', 'today', 'overdue'].includes(saved.deadline)) filters.deadline = saved.deadline
        for (const field of ['assignees', 'projectKeys', 'milestoneKeys', 'labelKeys', 'excludedLabelKeys'] as const) {
          if (Array.isArray(saved[field])) filters[field] = [...new Set<string>(saved[field].filter((value: unknown) => typeof value === 'string'))]
        }
        if (saved.state === 'all' || saved.state === 'closed') scope.state = saved.state
        const range = saved.range
        if (typeof range?.since === 'string' && typeof range.before === 'string' && Date.parse(range.since) <= Date.parse(range.before)) {
          scope.range = { since: new Date(range.since).toISOString(), before: new Date(range.before).toISOString() }
        }
      }
    } catch { /* Use defaults for missing storage or unreadable preferences. */ }
  }
  return { filters, scope }
}
