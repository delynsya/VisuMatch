<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps({
  seed: { type: String, default: 'visumatch' },
  active: { type: Boolean, default: false },
})

const containerRef = ref(null)
const containerWidth = ref(0)
let observer = null

const BAR_WIDTH = 3
const BAR_GAP = 2

const count = computed(() => {
  if (!containerWidth.value) return 60
  return Math.max(12, Math.min(420, Math.floor(containerWidth.value / (BAR_WIDTH + BAR_GAP))))
})

const heights = computed(() => {
  const seed = props.seed || 'visumatch'
  let hash = 7
  return Array.from({ length: count.value }, (_, index) => {
    const code = seed.charCodeAt(index % seed.length) || 11
    hash = (hash * 31 + code + index * 17) % 9973
    return 18 + (hash % 82)
  })
})

onMounted(() => {
  if (!containerRef.value) return
  containerWidth.value = containerRef.value.clientWidth
  observer = new ResizeObserver(() => {
    containerWidth.value = containerRef.value?.clientWidth || 0
  })
  observer.observe(containerRef.value)
})

onBeforeUnmount(() => {
  observer?.disconnect()
})
</script>

<template>
  <div
    ref="containerRef"
    class="flex h-full w-full items-center gap-[2px] overflow-hidden"
    aria-hidden="true"
  >
    <span
      v-for="(height, index) in heights"
      :key="index"
      class="shrink-0 rounded-full transition-colors"
      :class="active ? 'bg-brand/60' : 'bg-mist/25'"
      :style="{ width: `${BAR_WIDTH}px`, height: `${height}%` }"
    />
  </div>
</template>
