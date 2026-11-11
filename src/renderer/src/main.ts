import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import App from './App.vue'
import './style.css'
async function bootstrap(): Promise<void> {
  if (__WEB_DEV__) await import('./web-bridge')
  createApp(App).use(createPinia()).use(ElementPlus, { locale: zhCn }).mount('#app')
}
void bootstrap()
