<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Music, Upload } from 'lucide-vue-next'
import TimelineRuler from './TimelineRuler.vue'
import TimelineClip from './TimelineClip.vue'
import TimelineToolbar from './TimelineToolbar.vue'
import AudioClip from './AudioClip.vue'
import TextClip from './TextClip.vue'
import WaveformBars from './WaveformBars.vue'
import { clamp } from '../../utils/time'

const props = defineProps({
  timeline: { type: Array, default: () => [] },
  selectedClip: { type: Object, default: null },
  audioClips: { type: Array, default: () => [] },
  selectedAudioClip: { type: Object, default: null },
  textClips: { type: Array, default: () => [] },
  selectedTextClip: { type: Object, default: null },
  maxDuration: { type: Number, default: 60 },
  currentTime: { type: Number, default: 0 },
  arollMedia: { type: Object, default: null },
  isDraggingOver: { type: Boolean, default: false },
  isPlaying: { type: Boolean, default: false },
})

const emit = defineEmits([
  'select-clip',
  'select-audio',
  'select-text',
  'seek',
  'patch-clip',
  'patch-audio',
  'patch-text',
  'audio-fade',
  'drop-asset',
  'drop-files',
  'drag-over',
  'upload-aroll',
  'split',
  'delete',
  'refresh',
])

const T1_HEIGHT = 40
const V2_HEIGHT = 56
const A1_HEIGHT = 44

const viewportRef = ref(null)
const canvasRef = ref(null)
const viewportWidth = ref(0)
const zoom = ref(1)
const snapEnabled = ref(true)
let resizeObserver = null

const MIN_ZOOM = 0.5
const MAX_ZOOM = 8
const MIN_PX_PER_SECOND = 12

const basePxPerSecond = computed(() => {
  const duration = Math.max(props.maxDuration, 1)
  const width = viewportWidth.value || 900
  return Math.max(width / duration, MIN_PX_PER_SECOND)
})

const pxPerSecond = computed(() => basePxPerSecond.value * zoom.value)

const canvasWidth = computed(() =>
  Math.max(props.maxDuration * pxPerSecond.value, viewportWidth.value),
)

const playheadLeft = computed(() => `${props.currentTime * pxPerSecond.value}px`)

const arollWidth = computed(() => {
  const duration = props.arollMedia?.duration || 0
  return `${Math.max(duration * pxPerSecond.value, 0)}px`
})

const snapPoints = computed(() => {
  const points = new Set([0, props.maxDuration])
  const selectedId = props.selectedClip?.edl_id
  props.timeline.forEach((clip) => {
    if (clip.edl_id === selectedId) return
    points.add(clip.start_pos)
    points.add(clip.end_pos)
  })
  const selectedAudioId = props.selectedAudioClip?.id
  props.audioClips.forEach((clip) => {
    if (clip.id === selectedAudioId) return
    points.add(clip.start)
    points.add(clip.end)
  })
  const selectedTextId = props.selectedTextClip?.id
  props.textClips.forEach((clip) => {
    if (clip.id === selectedTextId) return
    points.add(clip.start)
    points.add(clip.end)
  })
  return Array.from(points)
})

const canSplit = computed(() => {
  if (props.selectedTextClip) {
    const clip = props.selectedTextClip
    return (
      props.currentTime > clip.start + 0.2 &&
      props.currentTime < clip.end - 0.2
    )
  }
  if (props.selectedAudioClip) {
    const clip = props.selectedAudioClip
    return (
      props.currentTime > clip.start + 0.2 &&
      props.currentTime < clip.end - 0.2
    )
  }
  const clip = props.selectedClip
  if (!clip) return false
  return (
    props.currentTime > clip.start_pos + 0.15 &&
    props.currentTime < clip.end_pos - 0.15
  )
})

const measure = () => {
  viewportWidth.value = viewportRef.value?.clientWidth || 0
}

const centerOnPlayhead = () => {
  const viewport = viewportRef.value
  if (!viewport) return
  const target = props.currentTime * pxPerSecond.value - viewport.clientWidth / 2
  viewport.scrollLeft = Math.max(0, target)
}

const setZoom = (value) => {
  zoom.value = clamp(value, MIN_ZOOM, MAX_ZOOM)
  nextTick(centerOnPlayhead)
}

const fitZoom = () => {
  const viewport = viewportRef.value
  if (!viewport) return
  const fit = (viewport.clientWidth / Math.max(props.maxDuration, 1)) / basePxPerSecond.value
  zoom.value = clamp(fit, MIN_ZOOM, MAX_ZOOM)
  nextTick(() => {
    if (viewportRef.value) viewportRef.value.scrollLeft = 0
  })
}

const timeFromClientX = (clientX) => {
  const rect = canvasRef.value?.getBoundingClientRect()
  if (!rect || rect.width === 0) return 0
  const ratio = clamp((clientX - rect.left) / rect.width, 0, 1)
  return Math.round(ratio * props.maxDuration * 10) / 10
}

let playheadDragging = false

const onPlayheadMove = (event) => {
  if (!playheadDragging) return
  emit('seek', timeFromClientX(event.clientX))
}

const stopPlayheadDrag = () => {
  playheadDragging = false
  window.removeEventListener('pointermove', onPlayheadMove)
  window.removeEventListener('pointerup', stopPlayheadDrag)
}

const startPlayheadDrag = (event) => {
  event.preventDefault()
  playheadDragging = true
  emit('seek', timeFromClientX(event.clientX))
  window.addEventListener('pointermove', onPlayheadMove)
  window.addEventListener('pointerup', stopPlayheadDrag)
}

const seekFromTrackClick = (event) => {
  emit('seek', timeFromClientX(event.clientX))
}

const hasAssetDrag = (event) =>
  Array.from(event.dataTransfer?.types || []).includes(
    'application/x-visumatch-asset',
  )

const onDragOver = (event) => {
  event.preventDefault()
  if (hasAssetDrag(event) && event.dataTransfer) {
    event.dataTransfer.dropEffect = 'copy'
  }
  emit('drag-over', true)
}

const onDragLeave = (event) => {
  const viewport = viewportRef.value
  if (viewport && event.relatedTarget && viewport.contains(event.relatedTarget)) {
    return
  }
  emit('drag-over', false)
}

const onDrop = (event) => {
  event.preventDefault()
  emit('drag-over', false)
  const raw = event.dataTransfer?.getData('application/x-visumatch-asset')
  if (raw) {
    try {
      const payload = JSON.parse(raw)
      const time = Math.min(
        timeFromClientX(event.clientX),
        Math.max(props.maxDuration - 0.5, 0),
      )
      emit('drop-asset', { payload, time })
    } catch {
      // ignore malformed payload
    }
    return
  }
  emit('drop-files', event)
}

watch(
  () => props.currentTime,
  (value) => {
    const viewport = viewportRef.value
    if (!viewport || !props.isPlaying) return
    const x = value * pxPerSecond.value
    if (x > viewport.scrollLeft + viewport.clientWidth - 32) {
      viewport.scrollLeft = x - viewport.clientWidth * 0.25
    }
  },
)

onMounted(() => {
  measure()
  resizeObserver = new ResizeObserver(measure)
  if (viewportRef.value) resizeObserver.observe(viewportRef.value)
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  stopPlayheadDrag()
})
</script>

<template>
  <section class="flex h-full min-h-0 flex-col border-t border-edge bg-deep">
    <TimelineToolbar
      :zoom="zoom"
      :min-zoom="MIN_ZOOM"
      :max-zoom="MAX_ZOOM"
      :snap-enabled="snapEnabled"
      :has-selection="Boolean(selectedClip || selectedAudioClip || selectedTextClip)"
      :can-split="canSplit"
      :clip-count="timeline.length"
      @zoom-in="setZoom(zoom * 1.4)"
      @zoom-out="setZoom(zoom / 1.4)"
      @fit="fitZoom"
      @toggle-snap="snapEnabled = !snapEnabled"
      @split="emit('split')"
      @delete="emit('delete')"
      @refresh="emit('refresh')"
    />

    <div class="flex min-h-0 flex-1">
      <div class="flex w-[104px] shrink-0 flex-col border-r border-edge bg-panel/70">
        <div class="flex h-[30px] items-center border-b border-edge px-3 font-mono text-[10px] uppercase tracking-wide text-mist">
          Waktu
        </div>
        <div
          class="flex items-center justify-between border-b border-edge px-3"
          :style="{ height: `${T1_HEIGHT}px` }"
        >
          <div>
            <p class="font-mono text-[11px] font-bold text-ink">T1</p>
            <p class="text-[9px] uppercase tracking-wide text-mist">Teks</p>
          </div>
          <span class="h-1.5 w-1.5 rounded-full bg-teal-tape"></span>
        </div>
        <div
          class="flex items-center justify-between border-b border-edge px-3"
          :style="{ height: `${V2_HEIGHT}px` }"
        >
          <div>
            <p class="font-mono text-[11px] font-bold text-ink">V2</p>
            <p class="text-[9px] uppercase tracking-wide text-mist">B-Roll</p>
          </div>
          <span class="h-1.5 w-1.5 rounded-full bg-ochre"></span>
        </div>
        <div
          class="flex items-center justify-between border-b border-edge px-3"
          :style="{ height: `${A1_HEIGHT}px` }"
        >
          <div>
            <p class="font-mono text-[11px] font-bold text-ink">A1</p>
            <p class="text-[9px] uppercase tracking-wide text-mist">Audio</p>
          </div>
          <span class="h-1.5 w-1.5 rounded-full bg-brand"></span>
        </div>
      </div>

      <div
        ref="viewportRef"
        class="relative min-w-0 flex-1 overflow-x-auto overflow-y-hidden ws-scroll"
        @dragover="onDragOver"
        @dragleave="onDragLeave"
        @drop="onDrop"
      >
        <div
          ref="canvasRef"
          class="relative flex min-h-full min-w-full flex-col"
          :style="{ width: `${canvasWidth}px` }"
        >
          <TimelineRuler
            :duration="maxDuration"
            :px-per-second="pxPerSecond"
            :current-time="currentTime"
            @seek="emit('seek', $event)"
          />

          <div
            class="relative ws-timeline-grid"
            :style="{ height: `${T1_HEIGHT + V2_HEIGHT + A1_HEIGHT}px` }"
            @click.self="seekFromTrackClick"
          >
            <div
              class="relative border-b border-edge/70 bg-deep/35"
              :style="{ height: `${T1_HEIGHT}px` }"
              @click.self="seekFromTrackClick"
            >
              <TextClip
                v-for="clip in textClips"
                :key="clip.id"
                :clip="clip"
                :selected="selectedTextClip?.id === clip.id"
                :px-per-second="pxPerSecond"
                :duration="maxDuration"
                :snap-enabled="snapEnabled"
                :snap-points="snapPoints"
                @select="emit('select-text', $event)"
                @patch="emit('patch-text', $event)"
              />

              <span
                v-if="textClips.length === 0"
                class="pointer-events-none absolute inset-0 flex items-center justify-center text-[10px] text-mist/50"
              >
                Tambah teks atau auto caption dari panel kiri
              </span>
            </div>

            <div
              class="relative border-b border-edge/70 bg-deep/40"
              :style="{ height: `${V2_HEIGHT}px` }"
              @click.self="seekFromTrackClick"
            >
              <TimelineClip
                v-for="clip in timeline"
                :key="clip.edl_id"
                :clip="clip"
                :selected="selectedClip?.edl_id === clip.edl_id"
                :px-per-second="pxPerSecond"
                :duration="maxDuration"
                :snap-enabled="snapEnabled"
                :snap-points="snapPoints"
                @select="emit('select-clip', $event)"
                @patch="emit('patch-clip', $event)"
              />

              <span
                v-if="timeline.length === 0"
                class="pointer-events-none absolute inset-0 flex items-center justify-center text-[11px] text-mist/60"
              >
                Tarik klip dari panel aset ke track V2
              </span>
            </div>

            <div
              class="relative border-b border-edge/70 bg-deep/30"
              :style="{ height: `${A1_HEIGHT}px` }"
              @click.self="seekFromTrackClick"
            >
              <AudioClip
                v-for="clip in audioClips"
                :key="clip.id"
                :clip="clip"
                :selected="selectedAudioClip?.id === clip.id"
                :px-per-second="pxPerSecond"
                :duration="maxDuration"
                :media-duration="clip.sourceDuration || arollMedia?.duration || clip.offsetEnd"
                :snap-enabled="snapEnabled"
                :snap-points="snapPoints"
                @select="emit('select-audio', $event)"
                @patch="emit('patch-audio', $event)"
                @fade="emit('audio-fade', $event)"
              />

              <div
                v-if="audioClips.length === 0 && arollMedia"
                class="absolute bottom-1 left-0 top-1 flex items-center overflow-hidden rounded-chip border border-brand/50 bg-brand/20"
                :style="{ width: arollWidth }"
              >
                <div class="absolute inset-0 px-1 opacity-70">
                  <WaveformBars :seed="arollMedia.file_name" active />
                </div>
                <div class="relative flex min-w-0 items-center gap-1.5 px-2 text-ink">
                  <Music class="h-3 w-3 shrink-0 text-brand" />
                  <span class="truncate text-[11px] font-medium">
                    {{ arollMedia.file_name }}
                  </span>
                </div>
              </div>

              <button
                v-if="audioClips.length === 0 && !arollMedia"
                type="button"
                class="absolute inset-x-1 bottom-1 top-1 flex w-[calc(100%-8px)] items-center justify-center gap-1.5 rounded-chip border border-dashed text-[11px] transition-colors"
                :class="
                  isDraggingOver
                    ? 'border-brand bg-brand/10 text-brand'
                    : 'border-edge text-mist hover:border-mist hover:text-ink'
                "
                @click="emit('upload-aroll')"
              >
                <Upload class="h-3.5 w-3.5" />
                Seret atau klik untuk mengunggah A-Roll
              </button>
            </div>

            <div
              class="pointer-events-none absolute bottom-0 top-0 z-30"
              :style="{ left: playheadLeft }"
            >
              <div class="h-full w-px bg-ink/90"></div>
              <div
                class="pointer-events-auto absolute -left-[5px] top-0 h-2.5 w-2.5 cursor-ew-resize rounded-full border border-deep bg-brand shadow"
                title="Geser playhead"
                @pointerdown="startPlayheadDrag"
              ></div>
            </div>
          </div>

          <div
            class="ws-timeline-grid min-h-[64px] flex-1 cursor-crosshair border-t border-edge/40 bg-deep/20"
            @click="seekFromTrackClick"
          >
            <div class="flex h-full items-center justify-center gap-2 text-[10px] text-mist/40">
              <span class="h-px w-6 bg-edge/60"></span>
              Klik untuk memindahkan playhead
              <span class="h-px w-6 bg-edge/60"></span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
