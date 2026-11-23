import { ref } from 'vue'
import type { Attachment } from '../../shared/types'

export function useAttachmentRemoval() {
  const removed = ref<Attachment[]>([])
  function toggle(asset: Attachment) {
    removed.value = removed.value.some(item => item.id === asset.id)
      ? removed.value.filter(item => item.id !== asset.id)
      : [...removed.value, asset]
  }
  return { removed, toggle }
}
