import { computed, markRaw, nextTick, ref, watch, type InjectionKey, type Raw, type Ref } from 'vue'
import type { IssueWindowTarget } from '../../shared/issueWindow'
import type { AttachmentTarget } from '../../shared/attachmentPreview'
import { plain, useWorkspace } from './store'
import { DraftImages } from './draftImages'
import type { Comment } from '../../shared/types'

interface Target { repo: string; number: number }
export interface DetailTab { key: string; target?: Target; attachment?: AttachmentTarget; sourceKey?: string; draft: string; files: Raw<DraftImages>; createdComment?: Comment; scroll: number; title: string; error: string; pinned: boolean }
export const openAttachmentTab: InjectionKey<(file: AttachmentTarget) => void> = Symbol('openAttachmentTab')
export const openLinkedIssue: InjectionKey<(target: IssueWindowTarget) => void> = Symbol('openLinkedIssue')
const fixedKey = 'directory'
function tab(key: string, target?: Target): DetailTab {
  return { key, target, draft: '', files: markRaw(new DraftImages()), scroll: 0, title: '', error: '', pinned: false }
}
function issueKey(target: Target): string { return JSON.stringify([target.repo, target.number]) }

export function useDetailTabs(scrollArea: Ref<HTMLElement | undefined>) {
  const store = useWorkspace()
  const tabs = ref<DetailTab[]>([tab(fixedKey)])
  const activeKey = ref(fixedKey)
  const active = computed(() => tabs.value.find(item => item.key === activeKey.value)!)
  const fixed = computed(() => tabs.value[0])
  let storageKey = '', revision = 0

  function persist(): void {
    if (!storageKey) return
    try {
      localStorage.setItem(storageKey, JSON.stringify({
        fixed: fixed.value.target,
        independent: tabs.value.slice(1).filter(item => !item.attachment).map(item => ({ ...item.target, title: item.title, pinned: item.pinned })),
        active: active.value.sourceKey || activeKey.value
      }))
    } catch { /* Tabs remain available in memory. */ }
  }
  // Older saved tabs have no caption. A closed issue may also be absent from the directory.
  const pendingTitles = new Set<DetailTab>()
  async function fillMissingTitle(item: DetailTab): Promise<void> {
    if (item.title || !item.target || item === fixed.value || pendingTitles.has(item) || !tabs.value.includes(item)) return
    const { repo, number } = item.target
    const workspace = store.workspaces[repo]
    if (!workspace) return
    pendingTitles.add(item)
    try {
      let title = workspace.snapshot.issues.find(issue => issue.number === number)?.title
      if (!title) {
        const result = await window.taskflow.issuePreview(plain(workspace.context), number)
        if (result.ok) title = result.data.title
      }
      if (title && !item.title && tabs.value.includes(item) && store.workspaces[repo]?.context.generation === workspace.context.generation) {
        item.title = title
        persist()
      }
    } catch { /* Opening the tab retries through the full detail request. */ }
    finally { pendingTitles.delete(item) }
  }
  async function restoreTitles(items: DetailTab[]): Promise<void> {
    for (const item of items) await fillMissingTitle(item)
  }
  watch(() => [store.detailContext?.repo, store.issue?.number, store.issue?.title] as const, ([repo, number, title]) => {
    const item = tabs.value.find(entry => entry !== fixed.value && entry.target?.repo === repo && entry.target?.number === number)
    if (item && title && item.title !== title) {
      item.title = title
      persist()
    }
  })
  function reset(): void {
    revision++
    storageKey = ''
    activeKey.value = fixedKey
    tabs.value = [tab(fixedKey)]
    store.detailRepo = ''
  }
  async function show(item: DetailTab, acknowledge = false): Promise<void> {
    if (active.value !== item) {
      if (scrollArea.value) active.value.scroll = scrollArea.value.scrollTop
      void fillMissingTitle(active.value)
    }
    const token = ++revision
    activeKey.value = item.key
    if (item.attachment) { persist(); return }
    store.detailRepo = item.key === fixedKey ? '' : item.target!.repo
    item.error = ''
    persist()
    if (!item.target) { store.clearDetail(); return }
    try {
      await store.selectIssue(item.target.number, acknowledge)
      if (token !== revision) return
      await nextTick()
      if (token === revision && scrollArea.value) scrollArea.value.scrollTop = item.scroll
    } catch (reason) {
      if (token === revision) item.error = (reason as Error).message || '工作内容加载失败。'
    }
  }
  function open(target: IssueWindowTarget, pin = false): void {
    if (store.workspaces[target.context.repo]?.context.generation !== target.context.generation) return
    const dest = { repo: target.context.repo, number: target.number }
    const key = issueKey(dest)
    let item = tabs.value.find(entry => entry.key === key)
    if (!item) {
      tabs.value.push(tab(key, dest))
      item = tabs.value[tabs.value.length - 1]
    }
    if (pin && !item.pinned) togglePin(item)
    void show(item, true)
  }
  function openAttachment(file: AttachmentTarget): void {
    const source = active.value.attachment
    const context = source?.context ?? store.detailContext
    if (context?.generation !== file.context.generation || context.repo !== file.context.repo || (source?.number ?? store.issue?.number) !== file.number) return
    const key = JSON.stringify(['attachment', file.context.generation, file.context.repo, file.number, file.uuid])
    let item = tabs.value.find(entry => entry.key === key)
    if (!item) {
      tabs.value.push({ ...tab(key), attachment: file, title: file.name })
      item = tabs.value[tabs.value.length - 1]
    }
    item.sourceKey = active.value.sourceKey || active.value.key
    void show(item)
  }
  function togglePin(item: DetailTab): void {
    const index = tabs.value.indexOf(item)
    if (index < 1) return
    const others = tabs.value.filter(entry => entry !== item)
    item.pinned = !item.pinned
    others.splice(1 + others.filter(entry => entry.pinned).length, 0, item)
    tabs.value = others
    persist()
  }
  function moveTab(item: DetailTab, target: DetailTab): void {
    const from = tabs.value.indexOf(item), to = tabs.value.indexOf(target)
    if (from < 1 || to < 1 || from === to || item.pinned !== target.pinned) return
    const ordered = tabs.value.slice()
    ordered.splice(from, 1)
    ordered.splice(to, 0, item)
    tabs.value = ordered
    persist()
  }
  async function removeUnpinned(): Promise<void> {
    const remaining = tabs.value.filter(item => item === fixed.value || item.pinned)
    const loading = remaining.includes(active.value) ? undefined : show(remaining[remaining.length - 1])
    tabs.value = remaining
    persist()
    await loading
  }
  async function remove(item: DetailTab): Promise<void> {
    const index = tabs.value.indexOf(item)
    if (index < 1 || item.pinned) return
    if (active.value === item) {
      const file = item.attachment
      let next = tabs.value[index - 1]
      if (file) {
        const matches = (entry: DetailTab) => entry.target?.repo === file.context.repo && entry.target.number === file.number
        let source = tabs.value.find(entry => entry.key === item.sourceKey && matches(entry)) || tabs.value.find(matches)
        if (!source) {
          const target = { repo: file.context.repo, number: file.number }
          tabs.value.push(tab(issueKey(target), target))
          source = tabs.value[tabs.value.length - 1]
        }
        next = source
      }
      const loading = show(next)
      tabs.value.splice(index, 1)
      persist()
      await loading
    } else {
      tabs.value.splice(index, 1)
      persist()
    }
  }
  async function restore(): Promise<void> {
    if (!store.config || !store.user || !store.context) return
    storageKey = 'gitea-task-flow.detail-tabs.' + JSON.stringify([store.config.baseUrl, store.user.id])
    const valid = (value: unknown): value is Target => {
      if (!value || typeof value !== 'object') return false
      const target = value as Target
      return typeof target.repo === 'string' && Object.hasOwn(store.workspaces, target.repo)
        && Number.isSafeInteger(target.number) && target.number > 0
    }
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || 'null')
      if (!saved) return
      if (valid(saved.fixed)) {
        fixed.value.target = saved.fixed
        store.activate(saved.fixed.repo)
      }
      for (const target of Array.isArray(saved.independent) ? saved.independent : []) {
        if (!valid(target) || tabs.value.some(item => item.key === issueKey(target))) continue
        const item = tab(issueKey(target), { repo: target.repo, number: target.number })
        if ('title' in target && typeof target.title === 'string') item.title = target.title
        item.pinned = 'pinned' in target && target.pinned === true
        tabs.value.push(item)
      }
      const selected = tabs.value.find(item => item.key === saved.active) || fixed.value
      void restoreTitles(tabs.value.filter(item => item !== selected))
      await show(selected)
    } catch { /* Ignore unreadable saved navigation. */ }
  }
  return { tabs, active, fixed, show, open, openAttachment, remove, moveTab, togglePin, removeUnpinned, restore, reset, persist }
}
