import type { User } from '../../shared/types'
import { assigneeSearchKeys } from '../../shared/assigneeSearch'

// Only inspect the token ending at the caret. Allow Chinese prose immediately before @.
export function mentionToken(before: string) {
  const match = /[@＠]([\p{L}\p{M}\p{N}_.-]*)$/u.exec(before)
  if (!match) return
  const previous = before.charAt(match.index - 1)
  const afterHan = /\p{Script=Han}/u.test(previous)
  if (previous && !afterHan && !/[\s，。！？、：；（【「“"'([{,:;!?]/.test(previous)) return
  return { query: match[1], length: match[0].length, prefix: afterHan ? ' ' : '' }
}

export function mentionIndex(users: User[]) {
  const unique = new Map<string, User>()
  for (const user of users) {
    const login = user?.login?.toLowerCase()
    if (!login || /\s/.test(login)) continue
    const previous = unique.get(login)
    if (!previous || (!previous.full_name && user.full_name)) unique.set(login, user)
  }
  return Array.from(unique.values(), user => ({ user, keys: assigneeSearchKeys(user) }))
}
