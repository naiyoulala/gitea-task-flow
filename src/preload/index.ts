import { contextBridge, ipcRenderer } from 'electron'
import type { TaskFlowApi } from '../shared/types'
const api: TaskFlowApi = {
  config: () => ipcRenderer.invoke('taskflow:config'),
  testConnection: input => ipcRenderer.invoke('taskflow:testConnection', input),
  connect: input => ipcRenderer.invoke('taskflow:connect', input),
  logout: () => ipcRenderer.invoke('taskflow:logout'),
  selectRepository: repo => ipcRenderer.invoke('taskflow:selectRepository', repo),
  refresh: context => ipcRenderer.invoke('taskflow:refresh', context),
  detail: (context, number) => ipcRenderer.invoke('taskflow:detail', context, number),
  saveIssue: (context, input, original) => ipcRenderer.invoke('taskflow:saveIssue', context, input, original),
  setIssueState: (context, original, state) => ipcRenderer.invoke('taskflow:setIssueState', context, original, state),
  addComment: (context, number, body) => ipcRenderer.invoke('taskflow:addComment', context, number, body),
  saveGroup: (context, kind, input, original) => ipcRenderer.invoke('taskflow:saveGroup', context, kind, input, original),
  setGroupState: (context, kind, original, closed) => ipcRenderer.invoke('taskflow:setGroupState', context, kind, original, closed),
  openExternal: url => ipcRenderer.invoke('taskflow:openExternal', url),
  setDirty: dirty => ipcRenderer.send('taskflow:dirty', dirty)
}
contextBridge.exposeInMainWorld('taskflow', api)
