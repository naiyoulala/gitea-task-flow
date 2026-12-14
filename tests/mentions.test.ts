import { expect, it } from 'vitest'
import { mentionIndex, mentionToken } from '../src/renderer/src/mentions'
import { matchesAssignee } from '../src/shared/assigneeSearch'

it('只识别光标前的提及，支持中文标点、全角输入和账号字符', () => {
  expect(mentionToken('@')).toEqual({ query: '', length: 1, prefix: '' })
  expect(mentionToken('请联系＠倪加')).toEqual({ query: '倪加', length: 3, prefix: ' ' })
  expect(mentionToken('确认：@a.b-c_d')).toEqual({ query: 'a.b-c_d', length: 8, prefix: '' })
  expect(mentionToken('先找 @abc\n再找 @njq')?.query).toBe('njq')
})

it('邮箱、网址、已结束的提及和转义文本不打开候选列表', () => {
  for (const value of ['a@b.com', 'https://example.test/@joe', '@alice ', '@@', '\\@name', '@张三，', '@a\n']) {
    expect(mentionToken(value)).toBeUndefined()
  }
})

it('按账号去重，保留姓名并允许通过账号、中文和拼音查找', () => {
  const index = mentionIndex([{ id: 1, login: 'user01' }, { id: 1, login: 'User01', full_name: '倪加奇' }, { id: 2, login: '' }])
  expect(index).toHaveLength(1)
  for (const q of ['user01', '倪', 'njq', 'nijiaqi']) expect(matchesAssignee(index[0].keys, q)).toBe(true)
})
