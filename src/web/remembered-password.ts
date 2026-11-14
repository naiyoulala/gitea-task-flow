import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { ApiError, normalizeBaseUrl } from '../main/api'
import type { ConnectionInput } from '../shared/types'

// The browser keeps the ciphertext in IndexedDB and the key in an HttpOnly cookie.
// Bind both pieces to the site, Gitea address and account that performed the login.
function associatedData(origin: string, input: ConnectionInput): Buffer {
  return Buffer.from(JSON.stringify([origin, normalizeBaseUrl(input.baseUrl), input.username]))
}

export function rememberPassword(origin: string, input: ConnectionInput) {
  const key = randomBytes(32), iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(associatedData(origin, input))
  const encrypted = Buffer.concat([cipher.update(input.password, 'utf8'), cipher.final()])
  return { key: key.toString('hex'), sealed: Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url') }
}

export function restorePassword(origin: string, input: ConnectionInput, key: string | undefined, sealed: unknown): string {
  try {
    if (!key || !/^[a-f0-9]{64}$/.test(key) || typeof sealed !== 'string') throw new Error()
    const bytes = Buffer.from(sealed, 'base64url')
    const cipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), bytes.subarray(0, 12))
    cipher.setAAD(associatedData(origin, input))
    cipher.setAuthTag(bytes.subarray(12, 28))
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8')
  } catch { throw new ApiError('REMEMBER_EXPIRED', '已保存的登录信息已失效，请重新输入密码。', 401) }
}
