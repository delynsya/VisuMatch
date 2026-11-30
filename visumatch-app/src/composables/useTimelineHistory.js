import { ref, computed } from 'vue'

const MAX_ENTRIES = 60

export function useTimelineHistory() {
  const past = ref([])
  const future = ref([])

  const canUndo = computed(() => past.value.length > 0)
  const canRedo = computed(() => future.value.length > 0)

  const record = (entry) => {
    if (!entry?.edlId || !entry.before || !entry.after) return
    past.value.push(entry)
    if (past.value.length > MAX_ENTRIES) {
      past.value.shift()
    }
    future.value = []
  }

  const takeUndo = () => {
    const entry = past.value.pop()
    if (!entry) return null
    future.value.push(entry)
    return entry
  }

  const takeRedo = () => {
    const entry = future.value.pop()
    if (!entry) return null
    past.value.push(entry)
    return entry
  }

  const clear = () => {
    past.value = []
    future.value = []
  }

  return { past, future, canUndo, canRedo, record, takeUndo, takeRedo, clear }
}
