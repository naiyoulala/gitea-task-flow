import { pinyin } from 'pinyin-pro'

const normalize = (value: string) => value.toLowerCase().replace(/ü/g, 'v').normalize('NFD').replace(/[\u0300-\u036f\s'’-]/g, '')
export function textSearchKeys(text: string): string[] {
  return [text, pinyin(text, { toneType: 'none', type: 'array', v: true }).join(''),
    pinyin(text, { toneType: 'none', pattern: 'first', type: 'array' }).join('')].map(normalize)
}
export function matchesText(keys: string[], query: string): boolean {
  const value = normalize(query.trim())
  return !value || keys.some(key => key.includes(value))
}
