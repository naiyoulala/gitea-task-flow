// Run only as the dedicated Playwright entry, with a disposable profile.
// Simulate OS callbacks without claiming the user's shortcuts or sending notifications.
const { app, Tray, globalShortcut, Notification, BrowserWindow, powerMonitor } = require('electron')
if (!process.env.TASKFLOW_USER_DATA || !process.env.TASKFLOW_TEST_HIDE) throw new Error('Missing isolated test profile')
if (process.platform === 'win32') {
  // Capture the identity without registering a shortcut on the test machine.
  app.setAppUserModelId = id => { globalThis.testAppId = id }
}
const keys = new Map()
globalShortcut.register = (key, fn) => {
  if (keys.has(key) || key === 'Control+F9') return false
  keys.set(key, fn)
  return true
}
globalShortcut.unregister = key => keys.delete(key)
const originalOn = Tray.prototype.on
globalThis.trayUsed = false
globalThis.overlayUsed = false
Tray.prototype.on = function(...args) {
  globalThis.trayUsed = true
  return originalOn.apply(this, args)
}
BrowserWindow.prototype.setOverlayIcon = () => { globalThis.overlayUsed = true }
globalThis.toasts = 0
Notification.prototype.show = () => { globalThis.toasts++ }
globalThis.pressFocusKey = key => keys.get(key)?.()
globalThis.registered = keys
globalThis.idleFor = 120
globalThis.elapsed = 0
const now = Date.now
Date.now = () => now() + globalThis.elapsed
app.whenReady().then(() => {
  powerMonitor.getSystemIdleTime = () => globalThis.idleFor
})
// Use real frameless windows and geometry, but keep smoke windows off the desktop.
BrowserWindow.prototype.show = function() { this.setOpacity(0); this.showInactive() }
BrowserWindow.prototype.focus = function() {}
require('../out/main/index.js')
