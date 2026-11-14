import type { PublicConfig } from '../shared/types'
import type { ChangeState } from '../main/issueChanges'

interface Profile {
  config: PublicConfig
  secret?: { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer }
  sealedPassword?: string
}
let opening: Promise<IDBDatabase> | undefined
function database(): Promise<IDBDatabase> {
  if (!opening) opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('gitea-task-flow', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('profile')
      request.result.createObjectStore('changes')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }).catch(error => { opening = undefined; throw error })
  return opening
}
async function read<T>(store: string, key: string): Promise<T | undefined> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const request = db.transaction(store).objectStore(store).get(key)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
async function write(store: string, update: (store: IDBObjectStore) => void): Promise<void> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, 'readwrite')
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
    update(transaction.objectStore(store))
  })
}
export const readProfile = () => read<Profile>('profile', 'connection')
export async function savedPassword(profile: Profile): Promise<string> {
  if (!profile.secret) return ''
  const { key, iv, ciphertext } = profile.secret
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext))
}
export async function saveProfile(config: PublicConfig, password = '', sealedPassword?: string): Promise<void> {
  const remember = !!(password || sealedPassword)
  const profile: Profile = { config: { ...config, remember, hasPassword: remember } }
  if (sealedPassword) profile.sealedPassword = sealedPassword
  else if (password) {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(password))
    profile.secret = { key, iv, ciphertext }
  }
  await write('profile', store => store.put(profile, 'connection'))
}
export const readBaseline = (key: string) => read<ChangeState>('changes', key)
export async function saveBaselines(updates: Record<string, ChangeState>) {
  await write('changes', store => {
    for (const [key, state] of Object.entries(updates)) {
      const current = store.get(key)
      current.onsuccess = () => {
        if (!current.result || current.result.revision < state.revision) store.put(state, key)
      }
    }
  })
}
