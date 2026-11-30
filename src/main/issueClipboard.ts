import { absoluteIssueTarget, type IssueWindowTarget } from '../shared/issueWindow'
import type { WorkspaceIdentity } from './operations'

export function watchIssueClipboard(
  session: WorkspaceIdentity,
  clipboard: Pick<Electron.Clipboard, 'readText' | 'writeText'>,
  openIssue: (target: IssueWindowTarget) => Promise<void>
) {
  const repositories = session.repositories.map(repo => repo.full_name)
  // Undefined until the first sample. Unrelated clipboard contents are represented by ''.
  let previousLink: string | undefined
  let stopped = false, pendingWrites = 0, writeRevision = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function resolve(href: string) {
    return absoluteIssueTarget(href, session.baseUrl, repositories, session.generation)
  }

  async function poll(): Promise<void> {
    try {
      if (pendingWrites) return
      const revision = writeRevision
      const href = (await clipboard.readText()).trim()
      if (stopped || revision !== writeRevision || href === previousLink) return
      const target = resolve(href)
      const hadBaseline = previousLink !== undefined
      previousLink = target ? href : ''
      if (hadBaseline && target) await openIssue(target)
    } catch { /* The clipboard may be busy or the window may have closed. Keep watching. */ }
    finally { if (!stopped) timer = setTimeout(poll, 750) }
  }

  void poll() // Take a baseline so logging in does not open an old clipboard link.
  return {
    async copyLink(value: string): Promise<void> {
      // A read already in flight can finish on either side of this write.
      writeRevision++
      pendingWrites++
      try {
        await clipboard.writeText(value)
        previousLink = resolve(value) ? value : ''
      } finally { pendingWrites-- }
    },
    stop(): void { stopped = true; clearTimeout(timer) }
  }
}
