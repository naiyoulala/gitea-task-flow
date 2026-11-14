import type { TaskFlowApi } from '../../shared/types'
declare global { const __WEB_APP__: boolean; interface Window { taskflow: TaskFlowApi } }
