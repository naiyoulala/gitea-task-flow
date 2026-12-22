import type { TaskFlowApi } from '../../shared/types'
declare global {
  const __WEB_APP__: boolean
  interface Window {
    taskflow: TaskFlowApi
    focusTimer: import('../../shared/focus/api').FocusApi
    dashboardExport?: {
      data(): Promise<import('../../shared/types').DashboardData>
      finish(result: { image?: string; error?: string }): void
    }
  }
}
