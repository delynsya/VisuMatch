<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Film } from 'lucide-vue-next'
import { describeBrollClip } from '../../utils/brollMatch'

const props = defineProps({
  clip: { type: Object, required: true },
  selected: { type: Boolean, default: false },
  pxPerSecond: { type: Number, default: 10 },
  duration: { type: Number, default: 60 },
  snapEnabled: { type: Boolean, default: true },
  snapPoints: { type: Array, default: () => [] },
  fadeIn: { type: Number, default: 0 },
  fadeOut: { type: Number, default: 0 },
  trackId: { type: String, default: '' },
  locked: { type: Boolean, default: false },
  opacity: { type: Number, default: 1 },
})

const emit = defineEmits(['select', 'patch', 'fade', 'track-hover', 'track-drop'])

const mode = ref(null)
const previewStart = ref(props.clip.start_pos)
const previewEnd = ref(props.clip.end_pos)
const previewFadeIn = ref(props.fadeIn || 0)
const previewFadeOut = ref(props.fadeOut || 0)
let originX = 0
let originY = 0
let baseStart = 0
let baseEnd = 0
let baseFadeIn = 0
let baseFadeOut = 0
let moved = false
let trackDragging = false
let lastClientY = 0

const MIN_DURATION = 0.4

watch(
  () => [props.clip.start_pos, props.clip.end_pos, props.fadeIn, props.fadeOut],
  () => {
    if (mode.value) return
    previewStart.value = props.clip.start_pos
    previewEnd.value = props.clip.end_pos
    previewFadeIn.value = props.fadeIn || 0
    previewFadeOut.value = props.fadeOut || 0
  },
)

const left = computed(() => `${previewStart.value * props.pxPerSecond}px`)
const width = computed(
  () =>
    `${Math.max((previewEnd.value - previewStart.value) * props.pxPerSecond, 6)}px`,
)

const previewLength = computed(() =>
  Math.max(0, previewEnd.value - previewStart.value),
)
const fadeInPx = computed(
  () => Math.min(previewFadeIn.value, previewLength.value) * props.pxPerSecond,
)
const fadeOutPx = computed(
  () => Math.min(previewFadeOut.value, previewLength.value) * props.pxPerSecond,
)

const isInternal = computed(() => Boolean(props.clip.asset_id))

const title = computed(() => {
  const clip = props.clip
  const range = `(${clip.start_pos}s - ${clip.end_pos}s)`
  if (clip.b_roll) {
    const info = describeBrollClip(clip.b_roll)
    const badge = info.badge ? ` [${info.badge}]` : ''
    return [
      `${info.keywordUtama || 'Klip B-Roll'} ${range}`,
      `Keyword utama: ${info.keywordUtama || '—'}`,
      `Query yang dipakai: ${info.queryDipakai || '—'}`,
      `Tingkat kecocokan: ${info.level}${badge}`,
      `Cocok karena: ${info.cocokKarena}`,
    ].join('\n')
  }
  const name =
    clip.user_clip?.display_name ||
    clip.asset?.title ||
    'Klip B-Roll'
  return `${name} ${range}`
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
  const dx = event.clientX - originX
  const dy = event.clientY - originY
  lastClientY = event.clientY
  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true

  if (
    mode.value === 'move' &&
    !props.locked &&
    Math.abs(dy) > 24 &&
    Math.abs(dy) > Math.abs(dx)
  ) {
    trackDragging = true
    emit('track-hover', { edlId: props.clip.edl_id, clientY: event.clientY })
    return
  }

  const delta = dx / props.pxPerSecond

  if (mode.value === 'fade-in') {
    previewFadeIn.value = Math.min(
      Math.max(0, baseFadeIn + delta),
      previewLength.value,
    )
    return
  }

  if (mode.value === 'fade-out') {
    previewFadeOut.value = Math.min(
      Math.max(0, baseFadeOut - delta),
      previewLength.value,
    )
    return
  }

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
  const currentMode = mode.value

  if (trackDragging) {
    trackDragging = false
    mode.value = null
    moved = false
    previewStart.value = props.clip.start_pos
    previewEnd.value = props.clip.end_pos
    emit('track-drop', { edlId: props.clip.edl_id, clientY: lastClientY })
    return
  }

  if (currentMode === 'fade-in' || currentMode === 'fade-out') {
    const changedFade =
      moved &&
      (Math.abs(previewFadeIn.value - baseFadeIn) > 0.01 ||
        Math.abs(previewFadeOut.value - baseFadeOut) > 0.01)
    if (changedFade) {
      emit('fade', {
        edlId: props.clip.edl_id,
        fadeIn: Math.round(previewFadeIn.value * 100) / 100,
        fadeOut: Math.round(previewFadeOut.value * 100) / 100,
      })
    } else {
      previewFadeIn.value = props.fadeIn || 0
      previewFadeOut.value = props.fadeOut || 0
    }
    mode.value = null
    moved = false
    return
  }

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
  if (props.locked) return
  mode.value = nextMode
  originX = event.clientX
  originY = event.clientY
  baseStart = props.clip.start_pos
  baseEnd = props.clip.end_pos
  baseFadeIn = props.fadeIn || 0
  baseFadeOut = props.fadeOut || 0
  previewStart.value = baseStart
  previewEnd.value = baseEnd
  previewFadeIn.value = baseFadeIn
  previewFadeOut.value = baseFadeOut
  moved = false
  trackDragging = false
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}

onBeforeUnmount(stopListening)
</script>

<template>
  <div
    :title="title"
    class="group absolute bottom-1 top-1 z-10 flex items-center gap-1.5 overflow-hidden rounded-chip border px-2 text-deep transition-[filter]"
    :class="[
      locked ? 'cursor-not-allowed' : 'cursor-grab active:cursor-grabbing',
      isInternal
        ? 'border-moss/60 bg-gradient-to-b from-moss to-moss/80'
        : 'border-ochre/60 bg-gradient-to-b from-ochre to-ochre/80',
      selected
        ? 'z-20 ring-2 ring-brand ring-offset-1 ring-offset-deep'
        : 'hover:brightness-110',
    ]"
    :style="{ left, width, opacity }"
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

    <div
      v-if="fadeInPx > 0"
      class="pointer-events-none absolute inset-0 z-10 bg-deep/50"
      :style="{ clipPath: `polygon(0 0, ${fadeInPx}px 0, 0 100%)` }"
    ></div>
    <div
      v-if="fadeOutPx > 0"
      class="pointer-events-none absolute inset-0 z-10 bg-deep/50"
      :style="{ clipPath: `polygon(calc(100% - ${fadeOutPx}px) 0, 100% 0, 100% 100%)` }"
    ></div>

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

    <Film class="hidden h-3 w-3 shrink-0 opacity-70 sm:block" />
    <span class="min-w-0 flex-1 truncate text-[11px] font-semibold">
      {{ clip.b_roll?.search_query || clip.user_clip?.display_name || clip.asset?.title || 'Klip B-Roll' }}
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
