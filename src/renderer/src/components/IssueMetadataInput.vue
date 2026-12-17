<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import type { Issue, IssueInput, Snapshot } from '../../../shared/types'
import { useWorkspace } from '../store'
import { labelStyle } from '../labelColors'
import { textSearchKeys, matchesText } from '../textSearch'
import { assigneeSearchKeys, matchesAssignee } from '../../../shared/assigneeSearch'
import type { MetadataField } from '../../../shared/issueForm'

const props = defineProps<{ field: MetadataField; form: IssueInput; original?: Issue; inline?: boolean; snapshot?: Snapshot }>()
const emit = defineEmits<{ close: [] }>()
const store = useWorkspace()
const catalog = computed(() => props.snapshot ?? store.detailSnapshot)
const control = ref<{ focus(): void; handleOpen?(): void }>()
onMounted(async () => {
  if (props.inline) {
    await nextTick()
    control.value?.focus()
    if (props.field === 'dueDate') control.value?.handleOpen?.()
  }
})
function visibility(open: boolean): void {
  query.value = ''
  if (!open) emit('close')
}
const openMilestones = computed(() => (catalog.value?.milestones || []).filter(m => m.state === 'open'))
const selectedMilestone = computed(() => catalog.value?.milestones.find(m => m.id === props.form.milestone) || (props.original?.milestone?.id === props.form.milestone ? props.original?.milestone : undefined))
const projects = computed(() => {
  const selected = props.form.project
  const ids = Array.isArray(selected) ? selected : selected ? [selected] : []
  const all = new Map([...(props.original?.projects || []), ...(catalog.value?.projects || [])].map(p => [p.id, p]))
  for (const id of ids) if (!all.has(id)) all.set(id, { id, title: `未知项目 #${id}`, description: '', is_closed: false })
  return [...all.values()].filter(p => !p.is_closed || ids.includes(p.id))
})
const assignees = computed(() => {
  const map = new Map((catalog.value?.assignees || []).map(u => [u.login, u]))
  for (const user of props.original?.assignees || []) map.set(user.login, user)
  return [...map.values()]
})
const query = ref('')
const assigneeIndex = computed(() => assignees.value.map(user => ({ user, keys: assigneeSearchKeys(user) })))
const filteredAssignees = computed(() => assigneeIndex.value.filter(item => matchesAssignee(item.keys, query.value)).map(item => item.user))
function filterOptions(value: string): void { query.value = value }
const labels = computed(() => {
  const options = new Map((catalog.value?.labels || []).map(label => [label.id, label]))
  for (const label of props.original?.labels || []) if (!options.has(label.id)) options.set(label.id, label)
  return [...options.values()]
})
const projectIndex = computed(() => projects.value.map(project => ({ project, keys: textSearchKeys(project.title) })))
const milestoneIndex = computed(() => openMilestones.value.map(milestone => ({ milestone, keys: textSearchKeys(milestone.title) })))
const labelIndex = computed(() => labels.value.map(label => ({ label, keys: textSearchKeys(label.name) })))
const noProjectKeys = textSearchKeys('未分配项目'), noMilestoneKeys = textSearchKeys('未分配里程碑')
</script>
<template>
  <el-select v-if="field === 'project'" ref="control" v-model="form.project" aria-label="项目"
    :multiple="Array.isArray(form.project)" :collapse-tags="inline" :reserve-keyword="!inline" placeholder="未分配项目" filterable
    :automatic-dropdown="inline" :filter-method="filterOptions" @visible-change="visibility" @change="query = ''">
    <template v-if="inline && Array.isArray(form.project)" #footer><slot name="footer"/></template>
    <el-option v-if="!Array.isArray(form.project)" v-show="matchesText(noProjectKeys, query)" label="未分配项目" :value="0"/>
    <el-option v-for="{ project, keys } in projectIndex" v-show="matchesText(keys, query)" :key="project.id"
      :label="project.is_closed ? project.title + '（已关闭，保留原关联）' : project.title" :value="project.id"/>
  </el-select>
  <el-select v-else-if="field === 'milestone'" ref="control" v-model="form.milestone" aria-label="里程碑"
    filterable :automatic-dropdown="inline" :filter-method="filterOptions" @visible-change="visibility">
    <template v-if="$slots.quickActions" #prefix><slot name="quickActions"/></template>
    <template #label="{ label }">{{ selectedMilestone?.state === 'closed' ? `${selectedMilestone.title}（已关闭，保留原关联）` : label }}</template>
    <el-option v-show="matchesText(noMilestoneKeys, query)" label="未分配里程碑" :value="0"/>
    <el-option v-for="{ milestone, keys } in milestoneIndex" v-show="matchesText(keys, query)" :key="milestone.id" :label="milestone.title" :value="milestone.id"/>
  </el-select>
  <el-select v-else-if="field === 'assignees'" ref="control" v-model="form.assignees" class="assignee-picker" aria-label="负责人" placeholder="选择负责人"
    multiple filterable :collapse-tags="inline" :automatic-dropdown="inline" :reserve-keyword="false" :filter-method="filterOptions" @visible-change="visibility" @change="query = ''">
    <template v-if="$slots.quickActions" #prefix><slot name="quickActions"/></template>
    <template v-if="inline" #footer><slot name="footer"/></template>
    <el-option v-for="u in filteredAssignees" :key="u.login" :label="u.full_name ? `${u.full_name} (${u.login})` : u.login" :value="u.login"/>
  </el-select>
  <el-select v-else-if="field === 'labels'" ref="control" v-model="form.labels" aria-label="标签管理" placeholder="选择标签" no-data-text="当前仓库暂无标签"
    multiple :clearable="!inline" filterable :collapse-tags="inline" :automatic-dropdown="inline" :reserve-keyword="false" :filter-method="filterOptions"
    @visible-change="visibility" @change="query = ''">
    <template v-if="inline" #footer><slot name="footer"/></template>
    <template v-if="!inline" #tag="{ data, deleteTag, selectDisabled }">
      <div v-for="item in data" :key="item.value" class="el-select__selected-item">
        <el-tag class="gitea-label" :style="labelStyle(labels.find(label => label.id === item.value)?.color)"
          :closable="!selectDisabled && !item.isDisabled" disable-transitions @close="deleteTag($event, item)">
          <span class="el-select__tags-text">{{ item.currentLabel }}</span>
        </el-tag>
      </div>
    </template>
    <el-option v-for="{ label, keys } in labelIndex" v-show="matchesText(keys, query)" :key="label.id"
      :label="label.name + (label.is_archived ? '（已归档）' : '')" :value="label.id" :disabled="label.is_archived && !form.labels.includes(label.id)">
      <span class="gitea-label label-chip" :style="labelStyle(label.color)">{{ label.name }}{{ label.is_archived ? '（已归档）' : '' }}</span>
    </el-option>
  </el-select>
  <el-date-picker v-else ref="control" v-model="form.dueDate" type="date" format="YYYY-MM-DD" value-format="YYYY-MM-DD" value-on-clear=""
    aria-label="截止时间" placeholder="选择截止日期"/>
</template>
