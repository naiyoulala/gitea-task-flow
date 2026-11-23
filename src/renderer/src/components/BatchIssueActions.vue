<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { ArrowDown } from '@element-plus/icons-vue'
import { issueForm } from '../../../shared/issueForm'
import type { Context, Issue, TreeNode } from '../../../shared/types'
import { plain, unwrap, useWorkspace } from '../store'
import IssueMetadataInput from './IssueMetadataInput.vue'

const props = defineProps<{ nodes: TreeNode[]; pending: boolean; prepare: () => Promise<boolean> }>()
const emit = defineEmits<{ busy: [boolean]; failed: [nodes: TreeNode[]] }>()
const store = useWorkspace()
const actions = { closed: '批量关闭', open: '批量打开', milestone: '批量修改里程碑', assignees: '批量修改负责人', labels: '批量修改标签', dueDate: '批量修改截止时间' } as const
type Action = keyof typeof actions
interface Target { node: TreeNode; context: Context; original: Issue }
const action = ref<Action>()
const targets = ref<Target[]>([])
const forms = ref<Record<string, ReturnType<typeof issueForm>>>({})
const commonForm = ref(issueForm())
const saving = ref(false), completed = ref(0), errors = ref<string[]>([])
const field = computed(() => action.value === 'open' || action.value === 'closed' ? undefined : action.value)

async function choose(value: Action) {
  if (props.pending || !props.nodes.length || !await props.prepare()) return
  const selected = new Map<string, Map<number, TreeNode>>()
  for (const node of props.nodes) {
    const repo = node.repo || store.context?.repo
    if (!repo || !node.issueNumber) continue
    if (!selected.has(repo)) selected.set(repo, new Map())
    selected.get(repo)!.set(node.issueNumber, node)
  }
  const items: Target[] = []
  for (const [repo, numbers] of selected) {
    const workspace = store.workspaces[repo]
    if (!workspace || workspace.snapshot.repository.archived) continue
    for (const issue of workspace.snapshot.issues) {
      const node = numbers.get(issue.number)
      if (node) items.push({ node, context: plain(workspace.context), original: plain(issue) })
    }
  }
  if (!items.length) return
  targets.value = items
  commonForm.value = issueForm()
  forms.value = Object.fromEntries([...new Set(items.map(item => item.context.repo))].map(repo => [repo, issueForm()]))
  completed.value = 0
  errors.value = []
  action.value = value
}
async function apply() {
  const operation = action.value
  if (!operation || props.pending || saving.value || errors.value.length) return
  saving.value = true
  emit('busy', true)
  const failures: TreeNode[] = []
  const current = (context: Context) => store.workspaces[context.repo]?.context.generation === context.generation
  try {
    for (const { node, context, original } of targets.value) {
      if (!current(context)) return
      try {
        let saved: Issue | undefined
        if (operation === 'open' || operation === 'closed') {
          if (original.state !== operation) saved = unwrap(await window.taskflow.setIssueState(plain(context), plain(original), operation))
        } else {
          const input = issueForm(original)
          const value = operation === 'dueDate' ? commonForm.value.dueDate : forms.value[context.repo][operation]
          if (JSON.stringify(input[operation]) !== JSON.stringify(value)) {
            saved = unwrap(await window.taskflow.saveIssue(plain(context), plain({ ...input, [operation]: value }), plain(original)))
          }
        }
        if (saved && current(context)) store.acceptIssue(saved, false, context)
      } catch (error) {
        failures.push(node)
        errors.value.push(`${context.repo} #${original.number} · ${(error as Error).message}`)
      }
      completed.value++
    }
    if (!targets.value.every(item => current(item.context))) return
    try {
      await store.refresh()
      if (targets.value.some(({ context, original }) => current(context) && context.repo === store.detailContext?.repo && original.number === store.issue?.number)) {
        await store.selectIssue(store.issue!.number, false, true)
      }
    } catch (error) { ElMessage.warning(`刷新失败：${(error as Error).message}`) }
    if (failures.length) emit('failed', failures)
    else {
      ElMessage.success(`已处理 ${completed.value} 项工作内容`)
      action.value = undefined
    }
  } finally { saving.value = false; emit('busy', false) }
}
</script>
<template>
  <el-dropdown class="batch-menu" trigger="click" :disabled="pending || !nodes.length" @command="choose">
    <button type="button" title="批量操作" :disabled="pending || !nodes.length">批量操作{{ nodes.length }}项<el-icon aria-hidden="true"><ArrowDown/></el-icon></button>
    <template #dropdown><el-dropdown-menu>
      <el-dropdown-item v-for="(label, key) in actions" :key="key" :command="key">{{ label }}</el-dropdown-item>
    </el-dropdown-menu></template>
  </el-dropdown>
  <el-dialog :model-value="!!action" :title="action && actions[action]" width="min(420px, 90vw)" align-center append-to-body
    :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" @update:model-value="action = undefined">
    <template v-if="action">
      <p v-if="errors.length" role="status">已处理 {{ completed - errors.length }} 项，{{ errors.length }} 项失败。</p>
      <p v-else>将对选中的 {{ targets.length }} 项工作内容执行“{{ actions[action] }}”。</p>
      <ul v-if="errors.length" class="batch-errors"><li v-for="message in errors" :key="message">{{ message }}</li></ul>
      <el-form v-else-if="field" :disabled="saving" label-position="top">
        <p v-if="field === 'labels' || field === 'assignees'">所选值将替换原有{{ field === 'labels' ? '标签' : '负责人' }}，留空可清除。</p>
        <IssueMetadataInput v-if="field === 'dueDate'" field="dueDate" :form="commonForm"/>
        <template v-else>
          <el-form-item v-for="(form, repo) in forms" :key="repo" :label="Object.keys(forms).length > 1 ? repo : undefined">
            <IssueMetadataInput :field="field" :form="form" :snapshot="store.workspaces[repo]?.snapshot"/>
          </el-form-item>
        </template>
      </el-form>
    </template>
    <template #footer>
      <el-button :disabled="saving" @click="action = undefined">{{ errors.length && !saving ? '完成' : '取消' }}</el-button>
      <el-button v-if="saving || !errors.length" type="primary" :loading="saving" :disabled="pending" @click="apply">{{ saving ? `${completed} / ${targets.length}` : '确认应用' }}</el-button>
    </template>
  </el-dialog>
</template>
<style scoped>
.batch-menu { margin-left: 8px; }
.batch-menu button { display: inline-flex; align-items: center; gap: 3px; border: 0; border-radius: 4px; padding: 3px 5px; background: var(--tf-accent-soft); color: var(--tf-link); font-size: 11px; cursor: pointer; }
.batch-menu button:disabled { color: var(--tf-muted); cursor: default; }
.batch-errors { max-height: 36vh; overflow: auto; padding-left: 20px; color: var(--el-color-danger); }
</style>
