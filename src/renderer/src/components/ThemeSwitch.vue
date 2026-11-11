<script setup lang="ts">
import { computed } from 'vue'
import { Check, Monitor, Moon, Sunny } from '@element-plus/icons-vue'
import { useTheme, type ThemePreference } from '../theme'
const { preference, setTheme } = useTheme()
const choices = [
  { value: 'light' as const, label: '亮色', icon: Sunny },
  { value: 'dark' as const, label: '暗色', icon: Moon },
  { value: 'system' as const, label: '跟随系统', icon: Monitor }
]
const selected = computed(() => choices.find(choice => choice.value === preference.value)!)
function change(command: ThemePreference): void { setTheme(command) }
</script>
<template>
  <el-dropdown trigger="click" placement="bottom-end" class="theme-switch" @command="change">
    <el-button :icon="selected.icon" circle aria-label="主题切换" :title="`主题：${selected.label}`"/>
    <template #dropdown><el-dropdown-menu class="theme-menu"><el-dropdown-item v-for="choice in choices" :key="choice.value" :command="choice.value" :icon="choice.icon" :class="{ 'theme-selected': preference === choice.value }"><span>{{ choice.label }}</span><el-icon v-if="preference === choice.value" class="theme-check"><Check/></el-icon></el-dropdown-item></el-dropdown-menu></template>
  </el-dropdown>
</template>
