import { contextBridge, ipcRenderer } from 'electron'
import type { TaskFlowApi } from '../shared/types'
import type { IssueWindowTarget } from '../shared/issueWindow'
import type { FocusApi, FocusSnapshot } from '../shared/focus/api'
import type { Sound } from '../shared/focus/timer'
const api: TaskFlowApi = {
  mcp: {
    status: () => ipcRenderer.invoke('taskflow:mcpStatus'),
    listen: (address, port) => ipcRenderer.invoke('taskflow:mcpListen', address, port),
    issueKey: () => ipcRenderer.invoke('taskflow:mcpIssueKey'),
    copyConfig: format => ipcRenderer.invoke('taskflow:mcpCopyConfig', format),
    revoke: () => ipcRenderer.invoke('taskflow:mcpRevoke'),
    onChange: listener => {
      const notify = (_: Electron.IpcRendererEvent, event: import('../shared/types').McpChangeNotice) => listener(event)
      ipcRenderer.on('taskflow:mcpChange', notify)
      return () => { ipcRenderer.removeListener('taskflow:mcpChange', notify) }
    }
  },
  issuePreview: (context, number) => ipcRenderer.invoke('taskflow:issuePreview', context, number),
  setClipboardMonitoring: enabled => ipcRenderer.invoke('taskflow:setClipboardMonitoring', enabled),
  openIssueWindow: (context, number) => ipcRenderer.invoke('taskflow:openIssueWindow', context, number),
  onClipboardIssue: listener => {
    const receive = async () => {
      const targets: IssueWindowTarget[] = await ipcRenderer.invoke('taskflow:takeClipboardIssues')
      for (const target of targets) listener(target)
    }
    ipcRenderer.on('taskflow:clipboardIssuesAvailable', receive)
    void receive() // Also pick up links copied while the main window was loading.
    return () => { ipcRenderer.removeListener('taskflow:clipboardIssuesAvailable', receive) }
  },
  issueWindowMetadata: context => ipcRenderer.invoke('taskflow:issueWindowMetadata', context),
  saveDashboardImage: dataUrl => ipcRenderer.invoke('taskflow:saveDashboardImage', dataUrl),
  saveDashboardMarkdown: markdown => ipcRenderer.invoke('taskflow:saveDashboardMarkdown', markdown),
  setZoom: percent => ipcRenderer.invoke('taskflow:setZoom', percent),
  config: () => ipcRenderer.invoke('taskflow:config'),
  testConnection: input => ipcRenderer.invoke('taskflow:testConnection', input),
  connect: input => ipcRenderer.invoke('taskflow:connect', input),
  logout: () => ipcRenderer.invoke('taskflow:logout'),
  selectRepository: (repo, state, range) => ipcRenderer.invoke('taskflow:selectRepository', repo, state, range),
  refresh: (context, state, range, issuesOnly) => ipcRenderer.invoke('taskflow:refresh', context, state, range, issuesOnly),
  detail: (context, number) => ipcRenderer.invoke('taskflow:detail', context, number),
  issueSearchFields: (context, number, source) => ipcRenderer.invoke('taskflow:issueSearchFields', context, number, source),
  closedMilestoneIssues: (context, milestone) => ipcRenderer.invoke('taskflow:closedMilestoneIssues', context, milestone),
  ackIssueChanges: (context, number, token) => ipcRenderer.invoke('taskflow:ackIssueChanges', context, number, token),
  issueChanges: context => ipcRenderer.invoke('taskflow:issueChanges', context),
  resetIssueChanges: context => ipcRenderer.invoke('taskflow:resetIssueChanges', context),
  saveIssue: (context, input, original) => ipcRenderer.invoke('taskflow:saveIssue', context, input, original),
  setIssueState: (context, original, state) => ipcRenderer.invoke('taskflow:setIssueState', context, original, state),
  addComment: (context, number, body) => ipcRenderer.invoke('taskflow:addComment', context, number, body),
  editComment: (context, number, id, original, body) => ipcRenderer.invoke('taskflow:editComment', context, number, id, original, body),
  deleteComment: (context, number, id, original) => ipcRenderer.invoke('taskflow:deleteComment', context, number, id, original),
  uploadIssueImage: (context, number, image) => ipcRenderer.invoke('taskflow:uploadIssueImage', context, number, image),
  uploadIssueAttachment: (context, number, file) => ipcRenderer.invoke('taskflow:uploadIssueAttachment', context, number, file),
  uploadCommentAttachment: (context, number, id, original, file) => ipcRenderer.invoke('taskflow:uploadCommentAttachment', context, number, id, original, file),
  deleteAttachment: (context, number, id, commentId) => ipcRenderer.invoke('taskflow:deleteAttachment', context, number, id, commentId),
  issueImage: (context, number, uuid) => ipcRenderer.invoke('taskflow:issueImage', context, number, uuid),
  previewIssueAttachment: (context, number, uuid) => ipcRenderer.invoke('taskflow:previewIssueAttachment', context, number, uuid),
  saveIssueAttachment: (context, number, uuid) => ipcRenderer.invoke('taskflow:saveIssueAttachment', context, number, uuid),
  saveGroup: (context, kind, input, original) => ipcRenderer.invoke('taskflow:saveGroup', context, kind, input, original),
  saveLabel: (context, input, original) => ipcRenderer.invoke('taskflow:saveLabel', context, input, original),
  setGroupState: (context, kind, original, closed) => ipcRenderer.invoke('taskflow:setGroupState', context, kind, original, closed),
  openExternal: url => ipcRenderer.invoke('taskflow:openExternal', url),
  copyIssueLink: url => ipcRenderer.invoke('taskflow:copyIssueLink', url),
  copyMcpReference: reference => ipcRenderer.invoke('taskflow:copyMcpReference', reference),
  setDirty: dirty => ipcRenderer.send('taskflow:dirty', dirty)
}
const focusRole = process.argv.find(arg => arg.startsWith('--taskflow-focus='))?.split('=')[1]
if (process.argv.includes('--taskflow-dashboard-export')) {
  contextBridge.exposeInMainWorld('dashboardExport', {
    data: () => ipcRenderer.invoke('dashboard:data'),
    finish: (result: { image?: string; error?: string }) => ipcRenderer.send('dashboard:result', result)
  })
} else {
  if (focusRole !== 'strip' && focusRole !== 'settings') contextBridge.exposeInMainWorld('taskflow', api)
  if (focusRole === 'workspace' || focusRole === 'strip' || focusRole === 'settings') {
    const focus: FocusApi = {
      role: focusRole, platform: process.platform,
      read: () => ipcRenderer.invoke('focus:read'),
      command: action => ipcRenderer.invoke('focus:command', action),
      save: changes => ipcRenderer.invoke('focus:save', changes),
      menu: open => ipcRenderer.invoke('focus:menu', open),
      recording: active => ipcRenderer.send('focus:recording', active),
      setMotion: focusRole === 'workspace' ? mode => ipcRenderer.send('focus:motion', mode) : undefined,
      onChange: listener => {
        const receive = (_: Electron.IpcRendererEvent, snapshot: FocusSnapshot) => listener(snapshot)
        ipcRenderer.on('focus:change', receive)
        return () => { ipcRenderer.removeListener('focus:change', receive) }
      },
      onSound: listener => {
        const play = (_: Electron.IpcRendererEvent, sound: Sound, volume: number) => listener(sound, volume)
        ipcRenderer.on('focus:sound', play)
        return () => { ipcRenderer.removeListener('focus:sound', play) }
      }
    }
    contextBridge.exposeInMainWorld('focusTimer', focus)
  }
}
