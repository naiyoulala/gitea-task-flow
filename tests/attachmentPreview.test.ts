import { describe, expect, it } from 'vitest'
import { decodeAttachmentText, matchesPreviewFormat, previewFormat } from '../src/shared/attachmentPreview'

describe('文本附件预览', () => {
  it.each(['记录.TXT', 'service.log', 'main.rs', 'app.tsx', 'page.vue', 'module.d.ts', 'index.HTML',
    '服务.py', 'script.ps1', 'build.gradle.kts', 'query.sql', 'config.yaml', 'Dockerfile', 'Dockerfile.dev', 'Makefile', '.env.local'])('%s 按纯文本打开', name => {
    expect(previewFormat(name)).toBe('text')
  })
  it('识别 CSV、空文本和不支持的扩展名', () => {
    expect(previewFormat('清单.CSV')).toBe('csv')
    expect(matchesPreviewFormat('空.txt', new Uint8Array())).toBe(true)
    expect(previewFormat('源码.js.zip')).toBeUndefined()
  })
  it('读取 UTF-8、带 BOM 的 UTF-16 和 GBK，保留缩进和换行', () => {
    const text = '中文\r\n\t语句'
    expect(decodeAttachmentText(Buffer.from('\ufeff' + text))).toBe(text)
    const utf16 = Buffer.from('\ufeff' + text, 'utf16le')
    expect(decodeAttachmentText(utf16)).toBe(text)
    expect(decodeAttachmentText(utf16.swap16())).toBe(text)
    expect(decodeAttachmentText(Uint8Array.of(0xd6, 0xd0, 0xce, 0xc4))).toBe('中文')
  })
  it('检查文本内容时允许跨采样边界的多字节字符，拒绝伪装为文本的二进制内容', () => {
    expect(matchesPreviewFormat('源.py', Buffer.from(' '.repeat(8191) + '中文'))).toBe(true)
    expect(matchesPreviewFormat('表.csv', Uint8Array.of(0, 1, 2))).toBe(false)
  })
})
