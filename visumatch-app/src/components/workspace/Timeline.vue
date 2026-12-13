<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Blend, Eye, EyeOff, Lock, Music, Trash2, Unlock, Upload } from 'lucide-vue-next'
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
  brollFades: { type: Object, default: () => ({}) },
  transitions: { type: Object, default: () => ({}) },
  tracks: { type: Array, default: () => [] },
  clipSettings: { type: Object, default: () => ({}) },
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
  'broll-fade',
  'drop-asset',
  'drop-files',
  'drag-over',
  'upload-aroll',
  'split',
  'trim-front',
  'trim-back',
  'apply-transition',
  'delete',
  'refresh',
  'add-track',
  'patch-track',
  'delete-track',
  'move-clip-track',
])

const T1_HEIGHT = 40
const V2_HEIGHT = 56
const A1_HEIGHT = 44
const HEADER_WIDTH = 104

const videoTracks = computed(() =>
  [...(props.tracks || [])]
    .filter((track) => track.kind === 'video')
    .sort((a, b) => b.order - a.order),
)

const textTrack = computed(
  () => (props.tracks || []).find((track) => track.kind === 'text') || null,
)
const audioTrack = computed(
  () => (props.tracks || []).find((track) => track.kind === 'audio') || null,
)

const tracksHeight = computed(
  () => T1_HEIGHT + videoTracks.value.length * V2_HEIGHT + A1_HEIGHT,
)

const clipsForTrack = (trackId) =>
  props.timeline.filter((clip) => (clip.track_layer || 'V1') === trackId)

const canDeleteTrack = (track) => {
  if (!track) return false
  return (
    (props.tracks || []).filter((item) => item.kind === track.kind).length > 1
  )
}

const requestDeleteTrack = (track) => {
  if (!track) return
  emit('delete-track', track)
}

const rowElements = new Map()
const dragTargetTrackId = ref('')

const setVideoRow = (trackId, element) => {
  if (element) rowElements.set(trackId, element)
  else rowElements.delete(trackId)
}

const findTrackAtY = (clientY) => {
  for (const [trackId, element] of rowElements.entries()) {
    const rect = element.getBoundingClientRect()
    if (clientY >= rect.top && clientY <= rect.bottom) return trackId
  }
  return null
}

const onTrackHover = ({ clientY }) => {
  dragTargetTrackId.value = findTrackAtY(clientY) || ''
}

const onTrackDrop = ({ edlId, clientY }) => {
  const trackId = findTrackAtY(clientY)
  dragTargetTrackId.value = ''
  const targetTrack = props.tracks.find((track) => track.id === trackId)
  if (targetTrack?.locked) return
  emit('move-clip-track', { edlId, trackId: trackId || '__new__' })
}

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

const textUnderPlayhead = computed(() =>
  props.textClips.find(
    (clip) =>
      props.currentTime > clip.start + 0.2 &&
      props.currentTime < clip.end - 0.2,
  ),
)

const audioUnderPlayhead = computed(() =>
  props.audioClips.find(
    (clip) =>
      props.currentTime > clip.start + 0.2 &&
      props.currentTime <
        clip.start + Math.max(0.2, clip.offsetEnd - clip.offsetStart) - 0.2,
  ),
)

const videoUnderPlayhead = computed(() =>
  props.timeline.find(
    (clip) =>
      props.currentTime > clip.start_pos + 0.15 &&
      props.currentTime < clip.end_pos - 0.15,
  ),
)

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
  if (clip) {
    return (
      props.currentTime > clip.start_pos + 0.15 &&
      props.currentTime < clip.end_pos - 0.15
    )
  }
  return Boolean(
    textUnderPlayhead.value ||
      audioUnderPlayhead.value ||
      videoUnderPlayhead.value,
  )
})

const canTrimFront = computed(() => {
  const at = props.currentTime
  if (props.selectedTextClip) {
    const clip = props.selectedTextClip
    return at > clip.start + 0.2 && at < clip.end - 0.2
  }
  if (props.selectedAudioClip) {
    const clip = props.selectedAudioClip
    return at > clip.start + 0.2 && at < clip.end - 0.2
  }
  if (props.selectedClip) {
    const clip = props.selectedClip
    return at > clip.start_pos + 0.15 && at < clip.end_pos - 0.15
  }
  return Boolean(
    textUnderPlayhead.value ||
      audioUnderPlayhead.value ||
      videoUnderPlayhead.value,
  )
})

const canTrimBack = computed(() => canTrimFront.value)

const transitionsForTrack = (trackId) => {
  const clips = clipsForTrack(trackId).sort(
    (a, b) => a.start_pos - b.start_pos,
  )
  const markers = []
  for (let index = 1; index < clips.length; index += 1) {
    const previous = clips[index - 1]
    const clip = clips[index]
    if (Math.abs(previous.end_pos - clip.start_pos) > 0.02) continue
    const transition = props.transitions[String(clip.edl_id)]
    if (!transition?.type) continue
    markers.push({ clip, transition })
  }
  return markers
}

const measure = () => {
  const width = viewportRef.value?.clientWidth || 0
  viewportWidth.value = Math.max(0, width - HEADER_WIDTH)
}

const centerOnPlayhead = () => {
  const viewport = viewportRef.value
  if (!viewport) return
  const usable = Math.max(1, viewport.clientWidth - HEADER_WIDTH)
  const target =
    HEADER_WIDTH + props.currentTime * pxPerSecond.value - usable / 2
  viewport.scrollLeft = Math.max(0, target)
}

const setZoom = (value) => {
  zoom.value = clamp(value, MIN_ZOOM, MAX_ZOOM)
  nextTick(centerOnPlayhead)
}

const fitZoom = () => {
  const viewport = viewportRef.value
  if (!viewport) return
  const usable = Math.max(1, viewport.clientWidth - HEADER_WIDTH)
  const fit = (usable / Math.max(props.maxDuration, 1)) / basePxPerSecond.value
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

const TRANSITION_MIME = 'application/x-visumatch-transition'

const hasAssetDrag = (event) =>
  Array.from(event.dataTransfer?.types || []).includes(
    'application/x-visumatch-asset',
  )

const hasTransitionDrag = (event) =>
  Array.from(event.dataTransfer?.types || []).includes(TRANSITION_MIME)

const findTransitionTarget = (time, trackId) => {
  const clips = clipsForTrack(trackId).sort(
    (a, b) => a.start_pos - b.start_pos,
  )
  const threshold = Math.max(0.35, 16 / pxPerSecond.value)
  let best = null
  for (let index = 1; index < clips.length; index += 1) {
    const previous = clips[index - 1]
    const clip = clips[index]
    if (Math.abs(previous.end_pos - clip.start_pos) > 0.02) continue
    const distance = Math.abs(time - clip.start_pos)
    if (distance <= threshold && (!best || distance < best.distance)) {
      best = { clip, distance }
    }
  }
  if (best) return best.clip
  for (const clip of clips) {
    const distance = Math.abs(time - clip.start_pos)
    if (distance <= threshold && (!best || distance < best.distance)) {
      best = { clip, distance }
    }
  }
  return best?.clip || null
}

const onDragOver = (event) => {
  event.preventDefault()
  if ((hasAssetDrag(event) || hasTransitionDrag(event)) && event.dataTransfer) {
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
  const transitionType = event.dataTransfer?.getData(TRANSITION_MIME)
  if (transitionType) {
    const trackId = findTrackAtY(event.clientY)
    const target = trackId
      ? findTransitionTarget(timeFromClientX(event.clientX), trackId)
      : null
    emit('apply-transition', {
      edlId: target?.edl_id || null,
      type: transitionType,
      fromDrop: true,
    })
    return
  }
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
    const x = HEADER_WIDTH + value * pxPerSecond.value
    const usable = Math.max(1, viewport.clientWidth - HEADER_WIDTH)
    if (x > viewport.scrollLeft + viewport.clientWidth - 32) {
      viewport.scrollLeft = x - usable * 0.25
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
      :can-trim-front="canTrimFront"
      :can-trim-back="canTrimBack"
      :clip-count="timeline.length"
      @zoom-in="setZoom(zoom * 1.4)"
      @zoom-out="setZoom(zoom / 1.4)"
      @fit="fitZoom"
      @toggle-snap="snapEnabled = !snapEnabled"
      @split="emit('split')"
      @trim-front="emit('trim-front')"
      @trim-back="emit('trim-back')"
      @delete="emit('delete')"
      @refresh="emit('refresh')"
      @add-track="emit('add-track')"
    />

    <div class="flex min-h-0 flex-1">
      <div
        ref="viewportRef"
        class="relative min-h-0 min-w-0 flex-1 overflow-auto ws-scroll"
        @dragover="onDragOver"
        @dragleave="onDragLeave"
        @drop="onDrop"
      >
        <div
          class="relative"
          :style="{ width: `${HEADER_WIDTH + canvasWidth}px` }"
        >
          <div class="sticky top-0 z-50 flex h-[30px] bg-panel">
            <div
              class="sticky left-0 z-[60] flex w-[104px] shrink-0 items-center border-b border-r border-edge bg-panel px-3 font-mono text-[10px] uppercase tracking-wide text-mist"
            >
              Waktu
            </div>
            <div class="shrink-0" :style="{ width: `${canvasWidth}px` }">
              <TimelineRuler
                :duration="maxDuration"
                :px-per-second="pxPerSecond"
                :current-time="currentTime"
                @seek="emit('seek', $event)"
              />
            </div>
          </div>

          <div class="flex" :style="{ minHeight: `${tracksHeight}px` }">
            <div class="sticky left-0 z-40 w-[104px] shrink-0 border-r border-edge bg-panel">
              <div
                class="flex items-center justify-between border-b border-edge px-3"
                :style="{ height: `${T1_HEIGHT}px` }"
              >
                <div>
                  <p class="font-mono text-[11px] font-bold text-ink">{{ textTrack?.id || 'T1' }}</p>
                  <p class="text-[9px] uppercase tracking-wide text-mist">Teks</p>
                </div>
                <div class="flex items-center gap-0.5">
                  <span class="h-1.5 w-1.5 rounded-full bg-teal-tape"></span>
                  <button
                    v-if="textTrack"
                    type="button"
                    class="flex h-5 w-5 items-center justify-center rounded-[4px] text-mist transition-colors hover:bg-signal/20 hover:text-signal disabled:cursor-not-allowed disabled:opacity-30"
                    :title="canDeleteTrack(textTrack) ? 'Hapus track teks' : 'Minimal harus tersisa satu track teks'"
                    :disabled="!canDeleteTrack(textTrack)"
                    @click="requestDeleteTrack(textTrack)"
                  >
                    <Trash2 class="h-3 w-3" />
                  </button>
                </div>
              </div>
              <div
                v-for="track in videoTracks"
                :key="track.id"
                class="flex items-center justify-between border-b border-edge px-2"
                :style="{ height: `${V2_HEIGHT}px` }"
              >
                <div class="min-w-0">
                  <p
                    class="font-mono text-[11px] font-bold"
                    :class="track.hidden ? 'text-mist line-through' : 'text-ink'"
                  >
                    {{ track.id }}
                  </p>
                  <p class="text-[9px] uppercase tracking-wide text-mist">
                    {{ track.id === 'V2' ? 'B-Roll' : 'Video' }}
                  </p>
                </div>
                <div class="flex items-center gap-0.5">
                  <button
                    type="button"
                    class="flex h-5 w-5 items-center justify-center rounded-[4px] text-mist transition-colors hover:bg-edge hover:text-ink"
                    :title="track.hidden ? 'Tampilkan track' : 'Sembunyikan track'"
                    @click="emit('patch-track', { id: track.id, hidden: !track.hidden })"
                  >
                    <EyeOff v-if="track.hidden" class="h-3 w-3" />
                    <Eye v-else class="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    class="flex h-5 w-5 items-center justify-center rounded-[4px] transition-colors hover:bg-edge"
                    :class="track.locked ? 'text-ochre' : 'text-mist hover:text-ink'"
                    :title="track.locked ? 'Buka kunci track' : 'Kunci track'"
                    @click="emit('patch-track', { id: track.id, locked: !track.locked })"
                  >
                    <Lock v-if="track.locked" class="h-3 w-3" />
                    <Unlock v-else class="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    class="flex h-5 w-5 items-center justify-center rounded-[4px] text-mist transition-colors hover:bg-signal/20 hover:text-signal disabled:cursor-not-allowed disabled:opacity-30"
                    :title="canDeleteTrack(track) ? 'Hapus track' : 'Minimal harus tersisa satu track video'"
                    :disabled="!canDeleteTrack(track)"
                    @click="requestDeleteTrack(track)"
                  >
                    <Trash2 class="h-3 w-3" />
                  </button>
                </div>
              </div>
              <div
                class="flex items-center justify-between border-b border-edge px-3"
                :style="{ height: `${A1_HEIGHT}px` }"
              >
                <div>
                  <p class="font-mono text-[11px] font-bold text-ink">{{ audioTrack?.id || 'A1' }}</p>
                  <p class="text-[9px] uppercase tracking-wide text-mist">Audio</p>
                </div>
                <div class="flex items-center gap-0.5">
                  <span class="h-1.5 w-1.5 rounded-full bg-brand"></span>
                  <button
                    v-if="audioTrack"
                    type="button"
                    class="flex h-5 w-5 items-center justify-center rounded-[4px] text-mist transition-colors hover:bg-signal/20 hover:text-signal disabled:cursor-not-allowed disabled:opacity-30"
                    :title="canDeleteTrack(audioTrack) ? 'Hapus track audio' : 'Minimal harus tersisa satu track audio'"
                    :disabled="!canDeleteTrack(audioTrack)"
                    @click="requestDeleteTrack(audioTrack)"
                  >
                    <Trash2 class="h-3 w-3" />
                  </button>
                </div>
              </div>
            </div>

            <div
              ref="canvasRef"
              class="relative shrink-0"
              :style="{ width: `${canvasWidth}px` }"
            >
              <div
                class="relative ws-timeline-grid"
                :style="{ height: `${tracksHeight}px` }"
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
                Tambah teks dari panel kiri
              </span>
            </div>

            <template v-for="track in videoTracks" :key="track.id">
              <div
                :ref="(element) => setVideoRow(track.id, element)"
                class="relative border-b border-edge/70 transition-colors"
                :class="[
                  track.hidden ? 'bg-deep/20 opacity-60' : 'bg-deep/40',
                  dragTargetTrackId === track.id
                    ? 'bg-brand/10 ring-1 ring-inset ring-brand/40'
                    : '',
                ]"
                :style="{ height: `${V2_HEIGHT}px` }"
                @click.self="seekFromTrackClick"
              >
                <TimelineClip
                  v-for="clip in clipsForTrack(track.id)"
                  :key="clip.edl_id"
                  :clip="clip"
                  :selected="selectedClip?.edl_id === clip.edl_id"
                  :px-per-second="pxPerSecond"
                  :duration="maxDuration"
                  :snap-enabled="snapEnabled"
                  :snap-points="snapPoints"
                  :fade-in="brollFades[clip.edl_id]?.fadeIn || 0"
                  :fade-out="brollFades[clip.edl_id]?.fadeOut || 0"
                  :track-id="track.id"
                  :locked="track.locked"
                  :opacity="clipSettings[clip.edl_id]?.opacity ?? 1"
                  @select="emit('select-clip', $event)"
                  @patch="emit('patch-clip', $event)"
                  @fade="emit('broll-fade', $event)"
                  @track-hover="onTrackHover"
                  @track-drop="onTrackDrop"
                />

                <button
                  v-for="marker in transitionsForTrack(track.id)"
                  :key="`transition-${marker.clip.edl_id}`"
                  type="button"
                  class="absolute top-0 z-30 flex h-4 w-4 -translate-x-1/2 items-center justify-center rounded-full border border-deep bg-brand text-deep shadow"
                  :style="{ left: `${marker.clip.start_pos * pxPerSecond}px` }"
                  :title="`Transisi ${marker.transition.type} Â· ${marker.transition.duration.toFixed(1)}s`"
                  @click.stop="emit('select-clip', marker.clip)"
                >
                  <Blend class="h-2.5 w-2.5" />
                </button>

                <span
                  v-if="timeline.length === 0 && videoTracks[0]?.id === track.id"
                  class="pointer-events-none absolute inset-0 flex items-center justify-center text-[11px] text-mist/60"
                >
                  Tarik klip dari panel aset ke track video
                </span>
              </div>
            </template>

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
                  class="pointer-events-none absolute bottom-0 top-0 z-[25]"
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
      </div>
    </div>
  </section>
</template>
