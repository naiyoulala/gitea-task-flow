import type { DeadlineFilter } from './types'

// Gitea deadlines represent calendar dates, even when serialized with a time zone.
export function calendarDate(value?: string | null): string {
  const day = value?.slice(0, 10) || ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith('0001')) return ''
  const parsed = new Date(`${day}T12:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : ''
}

export function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function weekMonday(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() + 6) % 7)
}

export function weekFriday(weekOffset: 0 | 1, now = new Date()): string {
  const friday = weekMonday(now)
  friday.setDate(friday.getDate() + 4 + weekOffset * 7)
  return localDay(friday)
}

function daysUntil(day: string, today: string): number {
  // ISO date-only strings parse at UTC midnight, so DST cannot shorten a day.
  return (Date.parse(day) - Date.parse(today)) / 86_400_000
}

export function matchesDeadline(value: string | null, state: string, filter: DeadlineFilter, today: string): boolean {
  const day = calendarDate(value)
  if (!day) return false
  if (filter === 'dated') return true
  const days = daysUntil(day, today)
  if (days < 0) return state === 'open'
  return filter === 'week' ? days < 7 : filter === 'today' && days === 0
}

export function issueDeadline(day: string, state: string | undefined, today: string) {
  if (state === 'open') {
    const days = daysUntil(day, today)
    if (days < 0) return { text: `已逾期 ${-days} 天`, tone: 'overdue' }
    if (days < 7) return { text: days === 0 ? '今天截止' : `剩余 ${days} 天`, tone: 'soon' }
  }
  return { text: `${day} 截止`, tone: '' }
}
