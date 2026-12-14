import { computed, ref, watch, type ComputedRef } from 'vue'
import { calendarDate } from '../../shared/dates'
import { inIssueRange } from '../../shared/issueRange'
import type { IssueDateRange, IssueState, Milestone, Workspace } from '../../shared/types'
import { textSearchKeys } from './textSearch'

export interface MetadataOption {
  key: string
  repo?: string
  id: number
  title: string
  color?: string
}

export function metadataOptions(workspaces: Workspace[], scope: { state: IssueState; range: IssueDateRange }, showEmptyGroups = false, selected: string[] = []) {
  const labels: MetadataOption[] = [{ key: 'none', id: 0, title: '无标签' }]
  const milestones: MetadataOption[] = []
  let hasUnassigned = false
  const names = workspaces.map(({ snapshot }) => snapshot.repository.name)
  for (const { context: { repo }, snapshot } of workspaces) {
    const name = snapshot.repository.name
    const displayName = names.indexOf(name) === names.lastIndexOf(name) ? name : repo
    const prefix = workspaces.length > 1 ? displayName + '/' : ''
    const repoLabels = new Map(snapshot.labels.map(label => [label.id, label]))
    const catalog = new Map(snapshot.milestones.map(m => [m.id, m]))
    const repoMilestones = new Map<number, Milestone>()
    for (const milestone of catalog.values()) {
      if ((showEmptyGroups && (scope.state === 'all' || scope.state === milestone.state)) || selected.includes(`${repo}:${milestone.id}`)) {
        repoMilestones.set(milestone.id, milestone)
      }
    }
    for (const issue of snapshot.issues) {
      for (const label of issue.labels || []) if (!repoLabels.has(label.id)) repoLabels.set(label.id, label)
      if (issue.pull_request || (scope.state !== 'all' && issue.state !== scope.state)) continue
      if (scope.state !== 'open' && !inIssueRange(issue.updated_at, scope.range)) continue
      if (!issue.milestone) hasUnassigned = true
      else if (!repoMilestones.has(issue.milestone.id)) {
        repoMilestones.set(issue.milestone.id, catalog.get(issue.milestone.id) || issue.milestone)
      }
    }
    for (const label of [...repoLabels.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))) {
      labels.push({ key: `${repo}:${label.id}`, repo, id: label.id, title: prefix + label.name, color: label.color })
    }
    const sorted = [...repoMilestones.values()].sort((a, b) => {
      const da = calendarDate(a.due_on) || calendarDate(a.title), db = calendarDate(b.due_on) || calendarDate(b.title)
      return (da && db ? db.localeCompare(da) : da ? -1 : db ? 1 : 0) || a.title.localeCompare(b.title, 'zh-CN')
    })
    for (const milestone of sorted) {
      milestones.push({ key: `${repo}:${milestone.id}`, repo, id: milestone.id,
        title: prefix + milestone.title + (milestone.state === 'closed' ? '（已关闭）' : '') })
    }
  }
  if (hasUnassigned) milestones.unshift({ key: 'none', id: 0, title: '未分配里程碑' })
  return { labels, milestones }
}

export function useMetadataFilter(options: ComputedRef<MetadataOption[]>, keys = ref<string[]>([])) {
  const index = computed(() => options.value.map(option => ({ ...option, searchKeys: textSearchKeys(option.title) })))
  const selected = computed(() => options.value.filter(option => keys.value.includes(option.key)))
  watch(options, () => {
    if (selected.value.length !== keys.value.length) {
      keys.value = keys.value.filter(key => selected.value.some(option => option.key === key))
    }
  })
  function idsFor(repo: string) {
    return selected.value.filter(option => !option.repo || option.repo === repo).map(option => option.id)
  }
  return { keys, index, idsFor }
}
