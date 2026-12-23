import { BrowserWindow, screen } from 'electron'
import { stripDimensions, stripMenuGap } from '../../shared/focus/api'
import type { FocusPreferences } from '../../shared/focus/preferences'
import type { Point } from './storage'

function fitStrip(position: Point, area: Electron.Rectangle, size: Electron.Size): Point {
  return {
    x: Math.max(area.x, Math.min(position.x, area.x + area.width - size.width)),
    y: Math.max(area.y, Math.min(position.y, area.y + area.height - size.height))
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
  // Reuse the requested offset. Native bounds can round up at fractional display scales.
  private menuOffset = 0
  private size: FocusPreferences['stripSize'] = 'medium'
  private pinned = false
  private wanted = false
  private ready = new Set<BrowserWindow>()

  constructor(private readonly options: WindowOptions, public position?: Point) {}

  private stripBounds(): Electron.Rectangle {
    const display = this.position ? screen.getDisplayNearestPoint(this.position) : screen.getPrimaryDisplay()
    const area = display.workArea
    const { width, height } = stripDimensions(this.size)
    const point = this.position ?? { x: area.x + area.width - width - 24, y: area.y + 24 }
    return { ...fitStrip(point, area, { width, height }), width, height }
  }

  private create(role: 'strip' | 'settings'): BrowserWindow {
    const small = role === 'strip'
    const view = new BrowserWindow({
      show: false, useContentSize: true, autoHideMenuBar: true, icon: this.options.icon,
      ...(small ? {
        title: '专注计时条', ...this.stripBounds(),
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
      if (small) this.menuOffset = 0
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
      view.setBounds(this.stripBounds())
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
    const y = bounds.y + this.menuOffset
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
    const dimensions = stripDimensions(this.size)
    const { width, height: stripHeight, scale } = dimensions
    const popupHeight = stripHeight + Math.ceil((stripMenuGap + 210) * scale)
    const height = open ? Math.min(popupHeight, area.height) : stripHeight
    const anchor = fitStrip({ x: bounds.x, y: bounds.y + this.menuOffset }, area, dimensions)
    const above = open && anchor.y + height > area.y + area.height && anchor.y - area.y > (area.height - stripHeight) / 2
    this.menuOffset = above ? height - stripHeight : 0
    const y = Math.max(area.y, Math.min(anchor.y - this.menuOffset, area.y + area.height - height))
    view.setBounds({ x: anchor.x, y, width, height })
    return above
  }

  adjust(pinned: boolean, size: FocusPreferences['stripSize']): void {
    this.pinned = pinned
    if (this.size !== size) {
      this.remember()
      this.size = size
      this.menuOffset = 0
      this.strip?.setBounds(this.stripBounds())
    }
    if (!this.strip) return
    if (this.strip.isAlwaysOnTop() !== pinned) this.strip.setAlwaysOnTop(pinned)
  }
}
