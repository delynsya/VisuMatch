<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import { formatClock, formatTimecode } from '../../utils/time'

const props = defineProps({
  duration: { type: Number, default: 60 },
  pxPerSecond: { type: Number, default: 10 },
  currentTime: { type: Number, default: 0 },
})

const emit = defineEmits(['seek'])

const rulerRef = ref(null)
const isScrubbing = ref(false)

const step = computed(() => {
  const candidates = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]
  return candidates.find((value) => value * props.pxPerSecond >= 58) || 300
})

const ticks = computed(() => {
  const result = []
  const total = Math.max(props.duration, 1)
  for (let time = 0; time <= total + 0.0001; time += step.value) {
    result.push({
      time,
      left: time * props.pxPerSecond,
      label:
        props.duration >= 3600
          ? formatTimecode(time)
          : formatClock(time),
    })
  }
  return result
})

const timeFromEvent = (event) => {
  const rect = rulerRef.value?.getBoundingClientRect()
  if (!rect || rect.width === 0) return 0
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
  return ratio * props.duration
}

const startScrub = (event) => {
  isScrubbing.value = true
  emit('seek', timeFromEvent(event))
  window.addEventListener('pointermove', onScrub)
  window.addEventListener('pointerup', stopScrub)
}

const onScrub = (event) => {
  if (!isScrubbing.value) return
  emit('seek', timeFromEvent(event))
}

const stopScrub = () => {
  isScrubbing.value = false
  window.removeEventListener('pointermove', onScrub)
  window.removeEventListener('pointerup', stopScrub)
}

onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onScrub)
  window.removeEventListener('pointerup', stopScrub)
})
</script>

<template>
  <div
    ref="rulerRef"
    class="relative h-[30px] shrink-0 cursor-ew-resize select-none border-b border-edge bg-panel/70"
    title="Klik atau geser untuk memindahkan playhead"
    @pointerdown.prevent="startScrub"
  >
    <div
      v-for="tick in ticks"
      :key="tick.time"
      class="absolute bottom-0 top-0 border-l"
      :class="tick.time === 0 ? 'border-mist/50' : 'border-edge/80'"
      :style="{ left: `${tick.left}px` }"
    >
      <span
        class="absolute left-1.5 top-1 whitespace-nowrap font-mono text-[10px] tabular-nums text-mist"
      >
        {{ tick.label }}
      </span>
      <span
        class="absolute bottom-0 left-0 h-1.5 w-px bg-mist/40"
        aria-hidden="true"
      ></span>
    </div>
  </div>
</template>
