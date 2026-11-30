<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Film } from 'lucide-vue-next'

const props = defineProps({
  clip: { type: Object, required: true },
  selected: { type: Boolean, default: false },
  pxPerSecond: { type: Number, default: 10 },
  duration: { type: Number, default: 60 },
  snapEnabled: { type: Boolean, default: true },
  snapPoints: { type: Array, default: () => [] },
})

const emit = defineEmits(['select', 'patch'])

const mode = ref(null)
const previewStart = ref(props.clip.start_pos)
const previewEnd = ref(props.clip.end_pos)
let originX = 0
let baseStart = 0
let baseEnd = 0
let moved = false

const MIN_DURATION = 0.4

watch(
  () => [props.clip.start_pos, props.clip.end_pos],
  () => {
    if (mode.value) return
    previewStart.value = props.clip.start_pos
    previewEnd.value = props.clip.end_pos
  },
)

const left = computed(() => `${previewStart.value * props.pxPerSecond}px`)
const width = computed(
  () =>
    `${Math.max((previewEnd.value - previewStart.value) * props.pxPerSecond, 6)}px`,
)

const isInternal = computed(() => Boolean(props.clip.asset_id))

const title = computed(() => {
  const name =
    props.clip.b_roll?.search_query ||
    props.clip.asset?.title ||
    'Klip B-Roll'
  return `${name} (${props.clip.start_pos}s - ${props.clip.end_pos}s)`
})

const snap = (value) => {
  const rounded = Math.round(value * 10) / 10
  if (!props.snapEnabled) return rounded
  const threshold = 8 / props.pxPerSecond
  let best = rounded
  let bestDistance = threshold
  for (const point of props.snapPoints) {
    const distance = Math.abs(value - point)
    if (distance <= bestDistance) {
      bestDistance = distance
      best = point
    }
  }
  return Math.round(best * 1000) / 1000
}

const onMove = (event) => {
  if (!mode.value) return
  const delta = (event.clientX - originX) / props.pxPerSecond
  if (Math.abs(event.clientX - originX) > 2) moved = true

  if (mode.value === 'move') {
    const length = baseEnd - baseStart
    let start = baseStart + delta
    start = Math.min(Math.max(start, 0), Math.max(0, props.duration - length))
    start = snap(start)
    start = Math.min(Math.max(start, 0), Math.max(0, props.duration - length))
    previewStart.value = start
    previewEnd.value = start + length
    return
  }

  if (mode.value === 'left') {
    let start = baseStart + delta
    start = Math.min(Math.max(start, 0), baseEnd - MIN_DURATION)
    start = snap(start)
    start = Math.min(Math.max(start, 0), baseEnd - MIN_DURATION)
    previewStart.value = start
    previewEnd.value = baseEnd
    return
  }

  let end = baseEnd + delta
  end = Math.max(Math.min(end, props.duration), baseStart + MIN_DURATION)
  end = snap(end)
  end = Math.max(Math.min(end, props.duration), baseStart + MIN_DURATION)
  previewStart.value = baseStart
  previewEnd.value = end
}

const stopListening = () => {
  window.removeEventListener('pointermove', onMove)
  window.removeEventListener('pointerup', onUp)
}

const onUp = () => {
  stopListening()
  const changed =
    moved &&
    (Math.abs(previewStart.value - baseStart) > 0.001 ||
      Math.abs(previewEnd.value - baseEnd) > 0.001)

  if (changed) {
    emit('patch', {
      edlId: props.clip.edl_id,
      start: Math.round(previewStart.value * 1000) / 1000,
      end: Math.round(previewEnd.value * 1000) / 1000,
    })
  } else {
    previewStart.value = props.clip.start_pos
    previewEnd.value = props.clip.end_pos
  }
  mode.value = null
  moved = false
}

const beginDrag = (event, nextMode) => {
  if (event.button !== undefined && event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  emit('select', props.clip)
  mode.value = nextMode
  originX = event.clientX
  baseStart = props.clip.start_pos
  baseEnd = props.clip.end_pos
  previewStart.value = baseStart
  previewEnd.value = baseEnd
  moved = false
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}

onBeforeUnmount(stopListening)
</script>

<template>
  <div
    :title="title"
    class="group absolute bottom-1 top-1 z-10 flex cursor-grab items-center gap-1.5 overflow-hidden rounded-chip border px-2 text-deep transition-[filter] active:cursor-grabbing"
    :class="[
      isInternal
        ? 'border-moss/60 bg-gradient-to-b from-moss to-moss/80'
        : 'border-ochre/60 bg-gradient-to-b from-ochre to-ochre/80',
      selected
        ? 'z-20 ring-2 ring-brand ring-offset-1 ring-offset-deep'
        : 'hover:brightness-110',
    ]"
    :style="{ left, width }"
    @pointerdown="beginDrag($event, 'move')"
  >
    <span
      class="absolute inset-y-0 left-0 z-20 w-1.5 cursor-ew-resize bg-deep/25 opacity-0 transition-opacity group-hover:opacity-100"
      :class="{ 'opacity-100': selected }"
      @pointerdown.stop="beginDrag($event, 'left')"
    ></span>
    <span
      class="absolute inset-y-0 right-0 z-20 w-1.5 cursor-ew-resize bg-deep/25 opacity-0 transition-opacity group-hover:opacity-100"
      :class="{ 'opacity-100': selected }"
      @pointerdown.stop="beginDrag($event, 'right')"
    ></span>

    <Film class="hidden h-3 w-3 shrink-0 opacity-70 sm:block" />
    <span class="min-w-0 flex-1 truncate text-[11px] font-semibold">
      {{ clip.b_roll?.search_query || clip.asset?.title || 'Klip B-Roll' }}
    </span>
    <span
      v-if="clip.b_roll?.mood"
      class="hidden shrink-0 rounded-[4px] bg-deep/20 px-1 py-0.5 text-[9px] uppercase tracking-wide lg:inline"
    >
      {{ clip.b_roll.mood }}
    </span>
    <span class="shrink-0 font-mono text-[10px] tabular-nums opacity-80">
      {{ (clip.end_pos - clip.start_pos).toFixed(1) }}s
    </span>
  </div>
</template>
