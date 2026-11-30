<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Music, VolumeX } from 'lucide-vue-next'
import WaveformBars from './WaveformBars.vue'
import { clamp } from '../../utils/time'

const props = defineProps({
  clip: { type: Object, required: true },
  selected: { type: Boolean, default: false },
  pxPerSecond: { type: Number, default: 10 },
  duration: { type: Number, default: 60 },
  mediaDuration: { type: Number, default: 60 },
  snapEnabled: { type: Boolean, default: true },
  snapPoints: { type: Array, default: () => [] },
})

const emit = defineEmits(['select', 'patch', 'fade'])

const MIN_LENGTH = 0.2

const mode = ref(null)
const previewStart = ref(props.clip.start)
const previewOffsetStart = ref(props.clip.offsetStart)
const previewOffsetEnd = ref(props.clip.offsetEnd)
const previewFadeIn = ref(props.clip.fadeIn || 0)
const previewFadeOut = ref(props.clip.fadeOut || 0)

let originX = 0
let baseStart = 0
let baseOffsetStart = 0
let baseOffsetEnd = 0
let baseFadeIn = 0
let baseFadeOut = 0
let moved = false

watch(
  () => [
    props.clip.start,
    props.clip.offsetStart,
    props.clip.offsetEnd,
    props.clip.fadeIn,
    props.clip.fadeOut,
  ],
  () => {
    if (mode.value) return
    previewStart.value = props.clip.start
    previewOffsetStart.value = props.clip.offsetStart
    previewOffsetEnd.value = props.clip.offsetEnd
    previewFadeIn.value = props.clip.fadeIn || 0
    previewFadeOut.value = props.clip.fadeOut || 0
  },
)

const previewLength = computed(() =>
  Math.max(MIN_LENGTH, previewOffsetEnd.value - previewOffsetStart.value),
)
const previewEnd = computed(() => previewStart.value + previewLength.value)
const left = computed(() => `${previewStart.value * props.pxPerSecond}px`)
const width = computed(
  () => `${Math.max(previewLength.value * props.pxPerSecond, 8)}px`,
)
const fadeInPx = computed(
  () => Math.min(previewFadeIn.value, previewLength.value) * props.pxPerSecond,
)
const fadeOutPx = computed(
  () => Math.min(previewFadeOut.value, previewLength.value) * props.pxPerSecond,
)

const volumePercent = computed(() => {
  const raw = Number(props.clip.volume ?? 1)
  return Math.round((raw > 2 ? raw / 100 : raw) * 100)
})

const committedEnd = computed(
  () =>
    props.clip.start +
    Math.max(MIN_LENGTH, props.clip.offsetEnd - props.clip.offsetStart),
)

const title = computed(
  () =>
    `${props.clip.name} · ${props.clip.start.toFixed(1)}–${committedEnd.value.toFixed(1)}s · Vol ${volumePercent.value}%`,
)

const round = (value) => Math.round(value * 1000) / 1000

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
    const length = baseOffsetEnd - baseOffsetStart
    let start = baseStart + delta
    start = Math.min(Math.max(start, 0), Math.max(0, props.duration - length))
    start = snap(start)
    start = Math.min(Math.max(start, 0), Math.max(0, props.duration - length))
    previewStart.value = start
    previewOffsetStart.value = baseOffsetStart
    previewOffsetEnd.value = baseOffsetEnd
    return
  }

  if (mode.value === 'left') {
    const baseLength = baseOffsetEnd - baseOffsetStart
    const minDelta = Math.max(-baseStart, -baseOffsetStart)
    const maxDelta = baseLength - MIN_LENGTH
    let applied = clamp(delta, minDelta, maxDelta)
    let start = baseStart + applied
    start = snap(start)
    applied = start - baseStart
    const offsetStart = Math.max(0, baseOffsetStart + applied)
    previewStart.value = start
    previewOffsetStart.value = offsetStart
    previewOffsetEnd.value = baseOffsetEnd
    previewFadeIn.value = Math.min(
      previewFadeIn.value,
      Math.max(MIN_LENGTH, baseOffsetEnd - offsetStart),
    )
    return
  }

  if (mode.value === 'right') {
    const maxOffsetEnd = Math.min(
      props.mediaDuration,
      baseOffsetStart + (props.duration - baseStart),
    )
    const minOffsetEnd = baseOffsetStart + MIN_LENGTH
    let offsetEnd = clamp(baseOffsetEnd + delta, minOffsetEnd, maxOffsetEnd)
    let end = baseStart + (offsetEnd - baseOffsetStart)
    end = snap(end)
    offsetEnd = clamp(
      baseOffsetStart + (end - baseStart),
      minOffsetEnd,
      maxOffsetEnd,
    )
    previewStart.value = baseStart
    previewOffsetStart.value = baseOffsetStart
    previewOffsetEnd.value = offsetEnd
    previewFadeOut.value = Math.min(
      previewFadeOut.value,
      Math.max(MIN_LENGTH, offsetEnd - baseOffsetStart),
    )
    return
  }

  if (mode.value === 'fade-in') {
    previewFadeIn.value = clamp(
      (event.clientX - originX) / props.pxPerSecond + baseFadeIn,
      0,
      previewLength.value,
    )
    return
  }

  if (mode.value === 'fade-out') {
    previewFadeOut.value = clamp(
      (originX - event.clientX) / props.pxPerSecond + baseFadeOut,
      0,
      previewLength.value,
    )
  }
}

const stopListening = () => {
  window.removeEventListener('pointermove', onMove)
  window.removeEventListener('pointerup', onUp)
}

const onUp = () => {
  stopListening()
  const currentMode = mode.value
  mode.value = null

  if (!moved) {
    previewStart.value = props.clip.start
    previewOffsetStart.value = props.clip.offsetStart
    previewOffsetEnd.value = props.clip.offsetEnd
    return
  }

  if (currentMode === 'fade-in' || currentMode === 'fade-out') {
    emit('fade', {
      id: props.clip.id,
      fadeIn: Math.round(previewFadeIn.value * 100) / 100,
      fadeOut: Math.round(previewFadeOut.value * 100) / 100,
    })
    return
  }

  emit('patch', {
    id: props.clip.id,
    start: round(previewStart.value),
    offsetStart: round(previewOffsetStart.value),
    offsetEnd: round(previewOffsetEnd.value),
  })
}

const beginDrag = (event, nextMode) => {
  if (event.button !== undefined && event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  emit('select', props.clip)
  mode.value = nextMode
  originX = event.clientX
  baseStart = props.clip.start
  baseOffsetStart = props.clip.offsetStart
  baseOffsetEnd = props.clip.offsetEnd
  baseFadeIn = props.clip.fadeIn || 0
  baseFadeOut = props.clip.fadeOut || 0
  previewStart.value = baseStart
  previewOffsetStart.value = baseOffsetStart
  previewOffsetEnd.value = baseOffsetEnd
  previewFadeIn.value = baseFadeIn
  previewFadeOut.value = baseFadeOut
  moved = false
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}

onBeforeUnmount(stopListening)
</script>

<template>
  <div
    :title="title"
    class="group absolute bottom-1 top-1 z-10 flex cursor-grab items-center gap-1.5 overflow-hidden rounded-chip border border-brand/60 bg-brand/25 text-ink transition-[filter] active:cursor-grabbing"
    :class="selected ? 'z-20 ring-2 ring-brand ring-offset-1 ring-offset-deep' : 'hover:brightness-110'"
    :style="{ left, width }"
    @pointerdown="beginDrag($event, 'move')"
  >
    <div class="absolute inset-0 opacity-70">
      <WaveformBars :seed="clip.name || 'audio'" active />
    </div>

    <div
      v-if="fadeInPx > 0"
      class="pointer-events-none absolute inset-0 bg-deep/60"
      :style="{ clipPath: `polygon(0 0, ${fadeInPx}px 0, 0 100%)` }"
    ></div>
    <div
      v-if="fadeOutPx > 0"
      class="pointer-events-none absolute inset-0 bg-deep/60"
      :style="{ clipPath: `polygon(calc(100% - ${fadeOutPx}px) 0, 100% 0, 100% 100%)` }"
    ></div>

    <span
      class="absolute inset-y-0 left-0 z-20 w-1.5 cursor-ew-resize bg-deep/30 opacity-0 transition-opacity group-hover:opacity-100"
      :class="{ 'opacity-100': selected }"
      @pointerdown.stop="beginDrag($event, 'left')"
    ></span>
    <span
      class="absolute inset-y-0 right-0 z-20 w-1.5 cursor-ew-resize bg-deep/30 opacity-0 transition-opacity group-hover:opacity-100"
      :class="{ 'opacity-100': selected }"
      @pointerdown.stop="beginDrag($event, 'right')"
    ></span>

    <button
      type="button"
      class="absolute left-0 top-0 z-30 h-2.5 w-2.5 cursor-ew-resize rounded-full border border-deep bg-brand"
      :class="{ 'opacity-100': selected, 'opacity-0 group-hover:opacity-100': !selected }"
      title="Geser untuk fade in"
      aria-label="Atur fade in"
      @pointerdown.stop="beginDrag($event, 'fade-in')"
    ></button>
    <button
      type="button"
      class="absolute right-0 top-0 z-30 h-2.5 w-2.5 cursor-ew-resize rounded-full border border-deep bg-brand"
      :class="{ 'opacity-100': selected, 'opacity-0 group-hover:opacity-100': !selected }"
      title="Geser untuk fade out"
      aria-label="Atur fade out"
      @pointerdown.stop="beginDrag($event, 'fade-out')"
    ></button>

    <div class="relative flex min-w-0 items-center gap-1.5 px-2">
      <VolumeX v-if="clip.muted" class="h-3 w-3 shrink-0 text-signal" />
      <Music v-else class="h-3 w-3 shrink-0 text-brand" />
      <span class="truncate text-[11px] font-medium">{{ clip.name }}</span>
      <span class="hidden shrink-0 font-mono text-[10px] text-mist sm:inline">
        {{ volumePercent }}%
      </span>
    </div>
  </div>
</template>
