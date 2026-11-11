import { expect, it } from 'vitest'
import { assigneeSearchKeys, matchesAssignee } from '../src/renderer/src/assigneeSearch'

it('按中文、账号、全拼、部分拼音和首字母查找负责人', () => {
  const keys = assigneeSearchKeys({ id: 1, login: 'account01', full_name: '周学杰' })
  for (const query of ['周学', 'account', 'zhouxuejie', 'xuej', 'ZXJ', 'zhou xue jie', 'zhōu xué jié', '']) expect(matchesAssignee(keys, query)).toBe(true)
  expect(matchesAssignee(keys, 'zhang')).toBe(false)
})
it('支持常见多音姓氏和 ü/v 输入', () => {
  const ni = assigneeSearchKeys({ id: 3, login: 'fixture-person', full_name: '倪加奇' })
  for (const query of ['njq', 'NIJIAQI', 'jia', '倪加']) expect(matchesAssignee(ni, query)).toBe(true)
  expect(matchesAssignee(assigneeSearchKeys({ id: 1, login: 'a', full_name: '单明' }), 'shanming')).toBe(true)
  const keys = assigneeSearchKeys({ id: 2, login: 'b', full_name: '吕明' })
  expect(matchesAssignee(keys, 'lvming')).toBe(true)
  expect(matchesAssignee(keys, 'lü ming')).toBe(true)
})
it('缺少中文姓名时仍可按账号筛选，不混淆账号', () => {
  expect(matchesAssignee(assigneeSearchKeys({ id: 1, login: 'Alice' }), 'ALI')).toBe(true)
  expect(matchesAssignee(assigneeSearchKeys({ id: 2, login: 'Bob' }), 'ALI')).toBe(false)
})
