import { contextBridge, ipcRenderer } from 'electron'
import type { TaskFlowApi } from '../shared/types'
const api: TaskFlowApi = {
  openIssueWindow: (context, number) => ipcRenderer.invoke('taskflow:openIssueWindow', context, number),
  issueWindowMetadata: context => ipcRenderer.invoke('taskflow:issueWindowMetadata', context),
  saveDashboardImage: dataUrl => ipcRenderer.invoke('taskflow:saveDashboardImage', dataUrl),
  setZoom: percent => ipcRenderer.invoke('taskflow:setZoom', percent),
  config: () => ipcRenderer.invoke('taskflow:config'),
  testConnection: input => ipcRenderer.invoke('taskflow:testConnection', input),
  connect: input => ipcRenderer.invoke('taskflow:connect', input),
  logout: () => ipcRenderer.invoke('taskflow:logout'),
  selectRepository: (repo, state, range) => ipcRenderer.invoke('taskflow:selectRepository', repo, state, range),
  refresh: (context, state, range, issuesOnly) => ipcRenderer.invoke('taskflow:refresh', context, state, range, issuesOnly),
  detail: (context, number) => ipcRenderer.invoke('taskflow:detail', context, number),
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
  issueImage: (context, number, uuid) => ipcRenderer.invoke('taskflow:issueImage', context, number, uuid),
  saveIssueAttachment: (context, number, uuid) => ipcRenderer.invoke('taskflow:saveIssueAttachment', context, number, uuid),
  saveGroup: (context, kind, input, original) => ipcRenderer.invoke('taskflow:saveGroup', context, kind, input, original),
  saveLabel: (context, input, original) => ipcRenderer.invoke('taskflow:saveLabel', context, input, original),
  setGroupState: (context, kind, original, closed) => ipcRenderer.invoke('taskflow:setGroupState', context, kind, original, closed),
  openExternal: url => ipcRenderer.invoke('taskflow:openExternal', url),
  copyIssueLink: url => ipcRenderer.invoke('taskflow:copyIssueLink', url),
  setDirty: dirty => ipcRenderer.send('taskflow:dirty', dirty)
}
contextBridge.exposeInMainWorld('taskflow', api)
