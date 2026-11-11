import { pinyin } from 'pinyin-pro'
import type { User } from '../../shared/types'

function normalize(value: string): string {
  return value.toLowerCase().replace(/ü/g, 'v').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\s'’-]/g, '')
}
export function assigneeSearchKeys(user: User): string[] {
  const name = user.full_name || ''
  return [user.login, name,
    pinyin(name, { toneType: 'none', mode: 'surname', type: 'array', v: true }).join(''),
    pinyin(name, { toneType: 'none', mode: 'surname', pattern: 'first', type: 'array' }).join('')
  ].map(normalize)
}
export function matchesAssignee(keys: string[], query: string): boolean {
  const value = normalize(query.trim())
  return !value || keys.some(key => key.includes(value))
}
