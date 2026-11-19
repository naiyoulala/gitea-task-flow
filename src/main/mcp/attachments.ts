import { z } from 'zod'
import { attachmentMarkdown } from '../../shared/attachments'
import { imageMime } from '../../shared/images'
import type { AttachmentUpload } from '../../shared/types'
import { chunkBytes, fileBytes } from './files'
import { Toolbox, issueFields, repoField, pageSchema, paging, paginate } from './tools'
import { ApiError } from '../api'

const base64 = z.string().max(Math.ceil(chunkBytes / 3) * 4)
const fileMeta = { name: z.string().trim().min(1).max(255), mimeType: z.string().max(120).default('application/octet-stream') }
export const uploadFile = z.union([z.strictObject({ fileId: z.uuid() }), z.strictObject({ ...fileMeta, base64 })])
type FileInput = z.output<typeof uploadFile>

export function fileInput(box: Toolbox, repo: string, input: FileInput): AttachmentUpload {
  return 'fileId' in input ? box.env.files.upload(box.env.scope, repo, input.fileId) : input
}
export async function upload(box: Toolbox, repo: string, number: number, input: FileInput) {
  const file = fileInput(box, repo, input)
  const asset = await box.ops.uploadIssueAttachment(box.context(repo), number, file)
  if ('fileId' in input) box.env.files.drop(input.fileId)
  return { ...asset, mimeType: file.mimeType, markdown: attachmentMarkdown(asset.name, file.mimeType, asset.browser_download_url) }
}
export function registerAttachments(box: Toolbox) {
  const { files, scope, signal, backend } = box.env
  box.tool('file_put_chunk', '分块暂存待上传文件。每块最多 256 KiB，offset 为字节偏移；后续块带回 fileId。', { ...repoField, ...fileMeta, fileId: z.uuid().optional(), size: z.int().min(0).max(fileBytes), offset: z.int().nonnegative(), base64 },
    z.object({ fileId: z.string(), nextOffset: z.int(), complete: z.boolean() }), 'write', input => files.put(scope, input.repo, input))
  box.tool('file_read_chunk', '按字节偏移读取下载文件的 Base64 分块。complete 表示文件读完并已释放。', { ...repoField, fileId: z.uuid(), offset: z.int().nonnegative() },
    z.object({ fileId: z.string(), base64: z.string(), offset: z.int(), nextOffset: z.int(), complete: z.boolean() }), 'read',
    input => files.read(scope, input.repo, input.fileId, input.offset, box.targets().map(c => c.repo)))
  box.tool('attachment_list', '列出工作内容及评论附件，并标明来源。', { ...issueFields, ...paging }, pageSchema, 'read', async input => {
    const ctx = box.context(input.repo)
    const [direct, detail] = await Promise.all([backend.listAttachments(ctx, input.number), box.ops.detail(ctx, input.number)])
    const items = [...direct.map(asset => ({ ...asset, commentId: null })), ...detail.comments.flatMap(c => (c.assets || []).map(asset => ({ ...asset, commentId: c.id })))]
    return paginate(items, input, [input.repo, input.number])
  })
  box.tool('attachment_upload', '上传暂存文件或内联小文件，返回附件及可插入正文或评论的 Markdown。', { ...issueFields, file: uploadFile }, z.looseObject({ uuid: z.string(), markdown: z.string() }), 'write', async input => {
    const asset = await upload(box, input.repo, input.number, input.file)
    box.changed(input.repo, input.number)
    return asset
  })
  box.tool('attachment_get', '验证附件归属并下载。小图片附预览，其余文件使用 file_read_chunk。', { ...issueFields, uuid: z.uuid() },
    z.object({ fileId: z.string(), repo: z.string(), uuid: z.string(), name: z.string(), size: z.int(), mimeType: z.string(), preview: z.string().optional() }), 'read', async input => {
    const source = await backend.prepareIssueAttachment(box.context(input.repo), input.number, input.uuid)
    let result: Record<string, unknown> | undefined
    await source.download(async (stream, contentType) => {
      const mimeType = contentType && contentType !== 'application/octet-stream' ? contentType : source.mimeType
      const ref = await files.receive(scope, input.repo, source.name, mimeType, source.size, stream, signal)
      result = { ...ref, repo: input.repo, uuid: input.uuid }
      if (ref.size <= chunkBytes) {
        const preview = files.preview(scope, input.repo, ref.fileId)
        const mimeType = imageMime(preview)
        if (mimeType) Object.assign(result, { mimeType, preview: preview.toString('base64') })
      }
    })
    if (!result) throw new ApiError('INCOMPLETE', '附件下载未完成。')
    return result
  })
}
