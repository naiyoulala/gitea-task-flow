import { expect, it } from 'vitest'
import { labelColor, labelStyle } from '../src/renderer/src/labelColors'
it('接受 Gitea 带或不带井号的颜色并统一格式', () => {
  expect(labelColor('AbCdEf')).toBe('#abcdef')
  expect(labelColor('#00AA00')).toBe('#00aa00')
  expect(labelStyle('00aa00').backgroundColor).toBe('#00aa00')
})
it('异常颜色使用安全的回退颜色', () => {
  for (const value of [undefined, '', 'red', 'url(https://other.test)', '#fff', '000000; color:red']) expect(labelColor(value)).toBe('#909399')
})
it('深色标签使用白字，浅色标签使用黑字', () => {
  expect(labelStyle('123456').color).toBe('#ffffff')
  expect(labelStyle('abcdef').color).toBe('#000000')
  expect(labelStyle('ffffff').color).toBe('#000000')
  expect(labelStyle('000000').color).toBe('#ffffff')
})
