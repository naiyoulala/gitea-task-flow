<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useId, watch } from 'vue'
import { matchesAssignee } from '../../../shared/assigneeSearch'
import { mentionIndex, mentionToken } from '../mentions'
import { useWorkspace } from '../store'
import { webZoomFactor } from '../zoom'

const props = defineProps<{ issueNumber?: number }>()
const store = useWorkspace()
const list = ref<HTMLElement>()
const id = useId()
const active = ref(0)
type Caret = { left: number; top: number; bottom: number }
type Replace = (length: number, text: string) => void
const popup = shallowRef<{ input: HTMLElement; query: string; caret: () => Caret; choose: (login: string) => void }>()
const position = ref({ left: '', top: '', maxHeight: '', transform: '' })
const index = computed(() => {
  const issue = store.issue
  const people = [...(store.detailSnapshot?.assignees || [])]
  if (issue && issue.number === props.issueNumber) {
    people.push(...(issue.assignees || []), issue.user, ...store.comments.map(comment => comment.user))
  }
  return mentionIndex(people)
})
const results = computed(() => {
  const query = popup.value?.query
  return query === undefined ? [] : index.value.filter(item => matchesAssignee(item.keys, query))
})
watch([() => popup.value?.input, active, results], ([input, current, matches], _, onCleanup) => {
  if (!input) return
  input.setAttribute('aria-controls', id)
  if (matches[current]) input.setAttribute('aria-activedescendant', id + '-' + current)
  onCleanup(() => {
    input.removeAttribute('aria-controls')
    input.removeAttribute('aria-activedescendant')
  })
})

function close() { popup.value = undefined }
function update(input: HTMLElement, before: string, caret: () => Caret, replace: Replace) {
  const token = mentionToken(before)
  if (!token) return close()
  active.value = 0
  popup.value = {
    input, query: token.query, caret,
    choose: login => {
      close()
      replace(token.length, token.prefix + '@' + login + ' ')
    }
  }
  place()
  nextTick(() => { if (list.value) list.value.scrollTop = 0 })
}

function place() {
  if (!popup.value) return
  const caret = popup.value.caret(), scale = webZoomFactor()
  const rect = popup.value.input.getBoundingClientRect()
  if (caret.bottom < Math.max(0, rect.top) || caret.top > Math.min(window.innerHeight, rect.bottom)) return close()
  const width = window.innerWidth / scale, height = window.innerHeight / scale
  const above = caret.top / scale - 6, below = height - caret.bottom / scale - 6
  const up = below < 224 && above > below
  position.value = {
    left: Math.max(6, Math.min(caret.left / scale, width - 276)) + 'px',
    top: (up ? above : height - below) + 'px',
    maxHeight: Math.min(224, Math.max(0, (up ? above : below) - 6)) + 'px',
    transform: up ? 'translateY(-100%)' : 'none'
  }
}
function scroll(event: Event) {
  if (event.target !== list.value) place()
}
watch(() => !!popup.value, (open, _, onCleanup) => {
  if (!open) return
  window.addEventListener('resize', place)
  window.addEventListener('scroll', scroll, true)
  onCleanup(() => {
    window.removeEventListener('resize', place)
    window.removeEventListener('scroll', scroll, true)
  })
})
watch(() => store.detailContext, close)
function keydown(event: KeyboardEvent) {
  if (!popup.value || event.isComposing || event.keyCode === 229) return
  const count = results.value.length
  if (event.key === 'Escape') close()
  else if (count && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
    active.value = (active.value + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
    list.value?.children[active.value]?.scrollIntoView({ block: 'nearest' })
  } else if (count && !event.shiftKey && !event.ctrlKey && !event.metaKey && ['Enter', 'Tab'].includes(event.key)) {
    popup.value.choose((results.value[active.value] ?? results.value[0]).user.login)
  } else {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab', 'Enter'].includes(event.key)) close()
    return
  }
  event.preventDefault()
  event.stopPropagation()
}
defineExpose({ update, close, keydown })
</script>

<template>
  <Teleport to="body">
    <div v-if="popup" :id="id" ref="list" role="listbox" aria-label="提及成员" class="mention-list"
      :style="position" @mousedown.prevent>
      <div v-for="({ user }, i) in results" :id="id + '-' + i" :key="user.login" role="option" :aria-selected="i === active"
        :title="user.full_name ? user.full_name + ' @' + user.login : '@' + user.login"
        @mousemove="active = i" @click="popup.choose(user.login)">
        <b aria-hidden="true">{{ (user.full_name || user.login).slice(0, 1).toUpperCase() }}</b>
        <strong v-if="user.full_name">{{ user.full_name }}</strong>
        <span>@{{ user.login }}</span>
      </div>
      <div v-if="!results.length" class="mention-empty">没有匹配的成员</div>
    </div>
  </Teleport>
</template>

<style scoped>
.mention-list { position: fixed; z-index: 3200; width: 270px; max-width: calc(100vw - 12px); padding: 4px; overflow-y: auto; overscroll-behavior: contain; background: var(--tf-surface); color: var(--tf-text); border: 1px solid var(--tf-border); border-radius: 8px; box-shadow: 0 6px 22px #0002; font-size: 13px; }
.mention-list > div { display: flex; align-items: center; gap: 8px; height: 36px; padding: 0 8px; border-radius: 5px; cursor: pointer; }
.mention-list [aria-selected="true"] { background: var(--tf-selected); color: var(--tf-link); }
.mention-list b { flex: none; width: 23px; line-height: 23px; text-align: center; border-radius: 50%; background: var(--tf-accent-soft); color: var(--tf-link); font-size: 12px; }
.mention-list strong, .mention-list span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mention-list strong { font-weight: 500; }
.mention-list span, .mention-list .mention-empty { color: var(--tf-secondary); font-size: 12px; cursor: inherit; }
</style>
