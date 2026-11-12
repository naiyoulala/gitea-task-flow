import { expect, it } from 'vitest'
import { matchesText, textSearchKeys } from '../src/renderer/src/textSearch'

it('matches project and label names by Chinese, full pinyin, initials and fragments', () => {
  for (const [name, queries] of [
    ['储能数字人', ['储能', 'chunengshuziren', 'CNSZR', 'shuzi', 'cn']],
    ['需要完善', ['需要', 'xuyaowanshan', 'xyws', 'wanshan']],
    ['无标签', ['wbq']], ['未分配项目', ['wfpxm']], ['云FSU二期', ['fsu']]
  ] as [string, string[]][]) {
    const keys = textSearchKeys(name)
    for (const query of [...queries, '', '  ']) expect(matchesText(keys, query)).toBe(true)
    expect(matchesText(keys, 'not-a-match')).toBe(false)
  }
})

it('matches milestone dates without separators', () => {
  const keys = textSearchKeys('2026-11-20')
  for (const query of ['1120', '20261120', '11-20', '2026', ' 1120 ']) expect(matchesText(keys, query)).toBe(true)
  expect(matchesText(keys, '1121')).toBe(false)
})
