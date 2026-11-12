import type { IssueDateRange } from './types'

export function issueDateRange(start: Date, end: Date): IssueDateRange {
  const since = new Date(start), before = new Date(end)
  since.setHours(0, 0, 0, 0)
  before.setHours(23, 59, 59, 999)
  return { since: since.toISOString(), before: before.toISOString() }
}

export function recentIssueRange(months = 1, now = new Date()): IssueDateRange {
  const start = new Date(now), day = start.getDate()
  start.setDate(1)
  start.setMonth(start.getMonth() - months)
  const lastDay = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate()
  start.setDate(Math.min(day, lastDay))
  return issueDateRange(start, now)
}

export function inIssueRange(updatedAt: string, range: IssueDateRange): boolean {
  const updated = Date.parse(updatedAt)
  return updated >= Date.parse(range.since) && updated <= Date.parse(range.before)
}
