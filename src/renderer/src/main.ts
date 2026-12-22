import { createApp, h, nextTick } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import { initializeTheme } from './theme'
import { initializeMotion } from './motion'
import { initializeZoom } from './zoom'
import App from './App.vue'
import FocusWidget from './focus/FocusWidget.vue'
import WorkDashboard from './components/WorkDashboard.vue'
import { useWorkspace } from './store'
import { dashboardJpeg } from './dashboardImage'
import './style.css'
import './theme.css'
async function bootstrap(): Promise<void> {
  initializeTheme()
  initializeMotion()
  if (!__WEB_APP__ && window.dashboardExport) {
    const bridge = window.dashboardExport
    try {
      const data = await bridge.data()
      const pinia = createPinia()
      const store = useWorkspace(pinia)
      store.syncedAt = new Date(data.syncedAt).toLocaleTimeString('zh-CN')
      store.localChanges = data.changes
      createApp({ render: () => h(WorkDashboard, { tree: data.tree, today: new Date(data.syncedAt), projects: [], projectKeys: [], pending: false }) })
        .use(pinia).use(ElementPlus, { locale: zhCn }).mount('#app')
      await nextTick()
      bridge.finish({ image: await dashboardJpeg(document.querySelector<HTMLElement>('.work-dashboard')!) })
    } catch (error) { bridge.finish({ error: (error as Error).message }) }
    return
  }
  if (__WEB_APP__) await import('./web-bridge')
  if (window.focusTimer?.role === 'strip' || window.focusTimer?.role === 'settings') {
    const strip = window.focusTimer.role === 'strip'
    document.title = strip ? '专注计时条' : '倒计时设置'
    document.documentElement.classList.add(strip ? 'focus-strip-window' : 'focus-settings-window')
    createApp(FocusWidget).use(ElementPlus, { locale: zhCn }).mount('#app')
    return
  }
  await initializeZoom()
  createApp(App).use(createPinia()).use(ElementPlus, { locale: zhCn }).mount('#app')
}
void bootstrap()
