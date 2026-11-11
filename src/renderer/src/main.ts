import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import { initializeTheme } from './theme'
import { initializeZoom } from './zoom'
import App from './App.vue'
import './style.css'
import './theme.css'
async function bootstrap(): Promise<void> {
  initializeTheme()
  if (__WEB_DEV__) await import('./web-bridge')
  await initializeZoom()
  createApp(App).use(createPinia()).use(ElementPlus, { locale: zhCn }).mount('#app')
}
void bootstrap()
