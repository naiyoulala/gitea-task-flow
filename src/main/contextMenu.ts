import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'

export function installCopyMenu(window: BrowserWindow): void {
  const contents = window.webContents
  contents.on('context-menu', (_event, params) => {
    const items: MenuItemConstructorOptions[] = []
    if (params.selectionText) items.push({
      label: '复制', accelerator: 'CmdOrCtrl+C', enabled: params.editFlags.canCopy,
      click: () => { if (!contents.isDestroyed()) contents.copy() }
    })
    if (params.mediaType === 'image' && params.hasImageContents) items.push({
      label: '复制图片',
      click: () => { if (!contents.isDestroyed()) contents.copyImageAt(params.x, params.y) }
    })
    if (params.isEditable) {
      if (items.length) items.push({ type: 'separator' })
      items.push({ label: '剪切', role: 'cut', enabled: params.editFlags.canCut },
        { label: '粘贴', role: 'paste', enabled: params.editFlags.canPaste },
        { label: '全选', role: 'selectAll', enabled: params.editFlags.canSelectAll })
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window })
  })
}
