import type { TaskFlowApi } from '../../shared/types'
declare global { const __WEB_DEV__: boolean; interface Window { taskflow: TaskFlowApi } }
