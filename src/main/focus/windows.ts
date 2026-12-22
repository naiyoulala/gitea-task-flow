import { BrowserWindow, screen } from 'electron'
import { stripWidth, stripHeight, stripMenuGap } from '../../shared/focus/api'
import type { Point } from './storage'

const popupHeight = stripHeight + stripMenuGap + 210

export function fitStrip(position: Point, area: Electron.Rectangle): Point {
  return {
    x: Math.max(area.x, Math.min(position.x, area.x + area.width - stripWidth)),
    y: Math.max(area.y, Math.min(position.y, area.y + area.height - stripHeight))
  }
}

interface WindowOptions {
  preload: string
  icon: string
  load(view: BrowserWindow): Promise<void>
  onMove(): void
  onBlurSettings(): void
}

export class FocusWindows {
  strip?: BrowserWindow
  settings?: BrowserWindow
  private above = false
  private pinned = false
  private wanted = false
  private ready = new Set<BrowserWindow>()

  constructor(private readonly options: WindowOptions, public position?: Point) {}

  private location(): Point {
    const display = this.position ? screen.getDisplayNearestPoint(this.position) : screen.getPrimaryDisplay()
    const area = display.workArea
    return fitStrip(this.position ?? { x: area.x + area.width - stripWidth - 24, y: area.y + 24 }, area)
  }

  private create(role: 'strip' | 'settings'): BrowserWindow {
    const small = role === 'strip'
    const view = new BrowserWindow({
      show: false, useContentSize: true, autoHideMenuBar: true, icon: this.options.icon,
      ...(small ? {
        title: '专注计时条', width: stripWidth, height: stripHeight, ...this.location(),
        frame: false, transparent: true, resizable: false, maximizable: false, fullscreenable: false,
        skipTaskbar: true, alwaysOnTop: this.pinned, hasShadow: false
      } : {
        title: '倒计时设置', width: 500, height: 540, minWidth: 390, minHeight: 360
      }),
      webPreferences: {
        preload: this.options.preload, additionalArguments: ['--taskflow-focus=' + role],
        sandbox: true, nodeIntegration: false, contextIsolation: true, partition: 'focus-' + role
      }
    })
    this[role] = view
    view.setMenu(null)
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    view.webContents.on('will-navigate', event => event.preventDefault())
    view.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    if (small) {
      view.on('move', () => this.remember())
    } else {
      view.on('blur', this.options.onBlurSettings)
      view.webContents.on('did-start-loading', this.options.onBlurSettings)
      view.webContents.on('render-process-gone', this.options.onBlurSettings)
    }
    view.on('closed', () => {
      this.ready.delete(view)
      this[role] = undefined
      if (small) this.above = false
      else this.options.onBlurSettings()
    })
    void this.options.load(view).then(() => {
      if (view.isDestroyed()) return
      this.ready.add(view)
      if (!small || this.wanted) this.reveal(view)
    }).catch(() => { if (!view.isDestroyed()) view.destroy() })
    return view
  }

  private reveal(view: BrowserWindow): void {
    if (!this.ready.has(view)) return
    if (view.isMinimized()) view.restore()
    view.show()
    view.focus()
  }

  showSettings(): void { this.reveal(this.settings ?? this.create('settings')) }

  show(): void {
    this.wanted = true
    const view = this.strip ?? this.create('strip')
    if (!view.isVisible() && !view.isMinimized()) {
      const { x, y } = this.location()
      view.setBounds({ x, y, width: stripWidth, height: stripHeight })
    }
    this.reveal(view)
  }
  hide(): void {
    this.wanted = false
    this.menu(false)
    this.strip?.hide()
  }

  private remember(): void {
    if (!this.strip || this.strip.isMinimized()) return
    const bounds = this.strip.getBounds()
    const y = bounds.y + (this.above ? bounds.height - stripHeight : 0)
    if (this.position?.x === bounds.x && this.position.y === y) return
    this.position = { x: bounds.x, y }
    this.options.onMove()
  }

  // The full window is only as tall as the strip when the menu is closed.
  // Near the bottom edge grow upwards without moving the drag handle.
  menu(open: boolean): boolean {
    const view = this.strip
    if (!view || view.isMinimized()) return false
    const bounds = view.getBounds()
    const area = screen.getDisplayMatching(bounds).workArea
    const height = open ? Math.min(popupHeight, area.height) : stripHeight
    const anchor = fitStrip({ x: bounds.x, y: bounds.y + (this.above ? bounds.height - stripHeight : 0) }, area)
    this.above = open && anchor.y + height > area.y + area.height && anchor.y - area.y > (area.height - stripHeight) / 2
    const y = Math.max(area.y, Math.min(anchor.y - (this.above ? height - stripHeight : 0), area.y + area.height - height))
    view.setBounds({ x: anchor.x, y, width: stripWidth, height })
    return this.above
  }

  adjust(pinned: boolean): void {
    this.pinned = pinned
    if (!this.strip) return
    if (this.strip.isAlwaysOnTop() !== pinned) this.strip.setAlwaysOnTop(pinned)
  }
}
