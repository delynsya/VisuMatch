<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  Film,
  Maximize,
  Minimize,
  Music,
  Pause,
  Play,
  RotateCcw,
  Upload,
} from 'lucide-vue-next'
import WaveformBars from './WaveformBars.vue'
import { clamp, formatClock, formatTimecode } from '../../utils/time'
import { hexToRgba, textOpacityAt } from '../../utils/textOverlay'

const props = defineProps({
  arollStreamUrl: { type: String, default: null },
  isAudioAroll: { type: Boolean, default: false },
  arollMedia: { type: Object, default: null },
  activeBroll: { type: Object, default: null },
  videoOpacity: { type: Number, default: 1 },
  isPlaying: { type: Boolean, default: false },
  currentTime: { type: Number, default: 0 },
  duration: { type: Number, default: 60 },
  aspectRatio: { type: String, default: '16:9' },
  isUploading: { type: Boolean, default: false },
  textClips: { type: Array, default: () => [] },
  selectedTextClip: { type: Object, default: null },
})

const emit = defineEmits([
  'update:aspectRatio',
  'toggle-play',
  'rewind',
  'upload-aroll',
  'select-text',
  'update:textPosition',
  'update:textContent',
])

const playerRef = ref(null)
const stageRef = ref(null)
const boxRef = ref(null)
const brollVideoEl = ref(null)
const arollVideoEl = ref(null)
const audioEl = ref(null)
const isFullscreen = ref(false)

const stageWidth = ref(0)
const stageHeight = ref(0)
const boxWidth = ref(0)
const boxHeight = ref(0)
let resizeObserver = null
let boxObserver = null

const aspectOptions = ['16:9', '9:16', '1:1']

const boxStyle = computed(() => {
  const numericRatio =
    props.aspectRatio === '9:16'
      ? 9 / 16
      : props.aspectRatio === '1:1'
        ? 1
        : 16 / 9
  const availableWidth = stageWidth.value || 640
  const availableHeight = stageHeight.value || 360
  let width = availableWidth
  let height = width / numericRatio
  if (height > availableHeight) {
    height = availableHeight
    width = height * numericRatio
  }
  return {
    width: `${Math.max(1, Math.floor(width))}px`,
    height: `${Math.max(1, Math.floor(height))}px`,
  }
})

const clipLabel = computed(() => {
  if (props.activeBroll) {
    return (
      props.activeBroll.b_roll?.search_query ||
      props.activeBroll.asset?.title ||
      'B-Roll'
    )
  }
  return props.arollMedia?.file_name || 'Monitor utama'
})

const showArollVideo = computed(
  () => !props.isAudioAroll && Boolean(props.arollStreamUrl),
)

const hasMedia = computed(
  () =>
    Boolean(props.arollStreamUrl) ||
    Boolean(props.activeBroll),
)

const measure = () => {
  const el = stageRef.value
  if (!el) return
  stageWidth.value = el.clientWidth
  stageHeight.value = el.clientHeight
}

const measureBox = () => {
  const el = boxRef.value
  if (!el) return
  boxWidth.value = el.clientWidth
  boxHeight.value = el.clientHeight
}

const editingId = ref(null)
const draftText = ref('')
const editRef = ref(null)

const setEditRef = (el) => {
  editRef.value = el || null
}

const activeTextClips = computed(() => {
  const editing = props.textClips.find((clip) => clip.id === editingId.value)
  return (props.textClips || []).filter(
    (clip) =>
      (editing && clip.id === editing.id) ||
      (props.currentTime >= clip.start - 0.001 &&
        props.currentTime < clip.end - 0.001),
  )
})

const textStyle = (clip) => {
  const height = boxHeight.value || 360
  const width = boxWidth.value || 640
  return {
    left: `${clip.x}%`,
    top: `${clip.y}%`,
    maxWidth: '86%',
    fontFamily: clip.font,
    fontSize: `${Math.max(8, (height * clip.fontSize) / 100)}px`,
    fontWeight: clip.bold ? 700 : 500,
    lineHeight: 1.2,
    color: clip.color,
    textAlign: clip.align,
    background: clip.background
      ? hexToRgba(clip.backgroundColor, clip.backgroundOpacity)
      : 'transparent',
    padding: clip.background
      ? `${Math.round(height * 0.012)}px ${Math.round(width * 0.02)}px`
      : '0',
    borderRadius: clip.background ? '6px' : '0',
    opacity:
      editingId.value === clip.id ? 1 : textOpacityAt(clip, props.currentTime),
    transform: 'translate(-50%, -50%)',
  }
}

const beginEditing = async (clip) => {
  editingId.value = clip.id
  draftText.value = clip.text || ''
  await nextTick()
  const el = editRef.value
  if (el) {
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }
}

const commitEditing = () => {
  if (!editingId.value) return
  const id = editingId.value
  const text = draftText.value
  editingId.value = null
  const original = props.textClips.find((clip) => clip.id === id)
  if (original && original.text !== text) {
    emit('update:textContent', { id, text })
  }
}

const cancelEditing = () => {
  editingId.value = null
  draftText.value = ''
}

const onEditKeydown = (event) => {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancelEditing()
    return
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    event.stopPropagation()
    commitEditing()
  }
}

let textDrag = null

const onTextPointerMove = (event) => {
  if (!textDrag) return
  const dx = event.clientX - textDrag.originX
  const dy = event.clientY - textDrag.originY
  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) textDrag.moved = true
  if (!textDrag.moved) return
  const rect = boxRef.value?.getBoundingClientRect()
  if (!rect || rect.width === 0 || rect.height === 0) return
  const x = clamp(textDrag.baseX + (dx / rect.width) * 100, 0, 100)
  const y = clamp(textDrag.baseY + (dy / rect.height) * 100, 0, 100)
  textDrag.x = x
  textDrag.y = y
  emit('update:textPosition', { id: textDrag.id, x, y })
}

const stopTextDrag = () => {
  window.removeEventListener('pointermove', onTextPointerMove)
  window.removeEventListener('pointerup', onTextPointerUp)
}

const onTextPointerUp = () => {
  const state = textDrag
  textDrag = null
  stopTextDrag()
  if (!state) return
  if (!state.moved) {
    beginEditing(state.clip)
    return
  }
  emit('update:textPosition', {
    id: state.id,
    x: Math.round(state.x * 100) / 100,
    y: Math.round(state.y * 100) / 100,
  })
}

const onTextPointerDown = (event, clip) => {
  if (event.button !== undefined && event.button !== 0) return
  if (editingId.value === clip.id) return
  event.preventDefault()
  event.stopPropagation()
  emit('select-text', clip)
  textDrag = {
    id: clip.id,
    clip,
    originX: event.clientX,
    originY: event.clientY,
    baseX: clip.x,
    baseY: clip.y,
    x: clip.x,
    y: clip.y,
    moved: false,
  }
  window.addEventListener('pointermove', onTextPointerMove)
  window.addEventListener('pointerup', onTextPointerUp)
}

const toggleFullscreen = async () => {
  const el = playerRef.value
  if (!el) return
  try {
    if (!document.fullscreenElement) {
      await el.requestFullscreen?.()
    } else {
      await document.exitFullscreen?.()
    }
  } catch {
    // fullscreen not permitted
  }
}

const onFullscreenChange = () => {
  isFullscreen.value = document.fullscreenElement === playerRef.value
  requestAnimationFrame(measure)
}

onMounted(() => {
  measure()
  measureBox()
  resizeObserver = new ResizeObserver(measure)
  if (stageRef.value) resizeObserver.observe(stageRef.value)
  boxObserver = new ResizeObserver(measureBox)
  if (boxRef.value) boxObserver.observe(boxRef.value)
  document.addEventListener('fullscreenchange', onFullscreenChange)
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  boxObserver?.disconnect()
  stopTextDrag()
  document.removeEventListener('fullscreenchange', onFullscreenChange)
})

defineExpose({ audioEl, arollVideoEl, brollVideoEl })
</script>

<template>
  <section ref="playerRef" class="flex h-full min-h-0 flex-col bg-panel">
    <div class="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-edge px-3">
      <div class="flex min-w-0 items-center gap-2">
        <span class="flex h-5 w-5 shrink-0 items-center justify-center rounded-chip bg-raise text-mist">
          <Film class="h-3 w-3" />
        </span>
        <span class="truncate text-xs font-medium text-ink">{{ clipLabel }}</span>
        <span
          v-if="activeBroll"
          class="hidden shrink-0 rounded-chip bg-brand/15 px-1.5 py-0.5 font-mono text-[10px] text-brand sm:inline"
        >
          V2 · {{ activeBroll.start_pos.toFixed(1) }}–{{ activeBroll.end_pos.toFixed(1) }}s
        </span>
      </div>

      <div class="flex shrink-0 items-center gap-1 rounded-chip bg-deep/60 p-0.5">
        <button
          v-for="option in aspectOptions"
          :key="option"
          type="button"
          class="rounded-[5px] px-2 py-1 font-mono text-[10px] transition-colors"
          :class="
            aspectRatio === option
              ? 'bg-brand/20 text-brand'
              : 'text-mist hover:text-ink'
          "
          :title="`Rasio pratinjau ${option}`"
          @click="emit('update:aspectRatio', option)"
        >
          {{ option }}
        </button>
      </div>
    </div>

    <div
      ref="stageRef"
      class="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-deep p-3"
      @dblclick="toggleFullscreen"
    >
      <div
        ref="boxRef"
        class="relative overflow-hidden rounded-card bg-black ws-video-glow"
        :style="boxStyle"
      >
        <video
          ref="brollVideoEl"
          v-show="activeBroll"
          playsinline
          muted
          preload="auto"
          class="absolute inset-0 h-full w-full object-contain"
          :style="{ opacity: videoOpacity }"
          @click="emit('toggle-play')"
        ></video>

        <video
          v-if="showArollVideo"
          ref="arollVideoEl"
          :src="arollStreamUrl"
          playsinline
          muted
          preload="auto"
          class="absolute inset-0 h-full w-full object-contain"
          :class="{ hidden: Boolean(activeBroll) }"
          @click="emit('toggle-play')"
        ></video>

        <div
          v-if="!activeBroll && isAudioAroll"
          class="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-gradient-to-b from-panel/60 to-black p-6"
        >
          <div class="flex h-12 w-12 items-center justify-center rounded-card bg-brand/15 text-brand">
            <Music class="h-6 w-6" />
          </div>
          <div class="max-w-full text-center">
            <p class="text-[10px] uppercase tracking-[0.16em] text-mist">Track audio A-Roll</p>
            <p class="mt-1 truncate text-sm font-medium text-ink">
              {{ arollMedia?.file_name || 'Belum ada audio' }}
            </p>
          </div>
          <div class="h-12 w-full max-w-xs">
            <WaveformBars :seed="arollMedia?.file_name || 'aroll'" active />
          </div>
        </div>

        <div
          v-if="!hasMedia"
          class="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center"
        >
          <div class="flex h-11 w-11 items-center justify-center rounded-card border border-edge bg-panel text-mist">
            <Film class="h-5 w-5" />
          </div>
          <p class="text-sm font-medium text-ink">Belum ada media</p>
          <p class="max-w-[240px] text-[11px] leading-relaxed text-mist">
            Unggah A-Roll atau pilih klip B-Roll untuk melihat pratinjau.
          </p>
          <button
            type="button"
            class="mt-1 flex h-8 items-center gap-1.5 rounded-chip border border-edge bg-raise px-3 text-[11px] font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
            :disabled="isUploading"
            @click="emit('upload-aroll')"
          >
            <Upload class="h-3.5 w-3.5" />
            {{ isUploading ? 'Mengunggah...' : 'Unggah A-Roll' }}
          </button>
        </div>

        <span
          v-if="activeBroll"
          class="pointer-events-none absolute left-2 top-2 rounded-chip bg-deep/80 px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-mist"
        >
          B-Roll · {{ activeBroll.b_roll?.mood || 'klip' }}
        </span>

        <div class="pointer-events-none absolute inset-0 z-20">
          <template v-for="clip in activeTextClips" :key="clip.id">
            <textarea
              v-if="editingId === clip.id"
              :ref="setEditRef"
              v-model="draftText"
              :style="[textStyle(clip), { width: '70%' }]"
              class="pointer-events-auto absolute resize-none overflow-hidden whitespace-pre-wrap border-0 outline-none"
              rows="1"
              @pointerdown.stop
              @keydown="onEditKeydown"
              @blur="commitEditing"
            ></textarea>
            <div
              v-else
              :style="textStyle(clip)"
              class="pointer-events-auto absolute cursor-move select-none whitespace-pre-wrap break-words"
              :class="
                selectedTextClip?.id === clip.id
                  ? 'ring-2 ring-brand ring-offset-2 ring-offset-black'
                  : ''
              "
              :title="`${clip.text || 'Teks'} · klik untuk edit, geser untuk pindah`"
              @pointerdown="onTextPointerDown($event, clip)"
            >
              {{ clip.text }}
            </div>
          </template>
        </div>
      </div>

      <button
        type="button"
        class="absolute bottom-3 right-3 flex h-8 w-8 items-center justify-center rounded-chip border border-edge/80 bg-deep/80 text-mist backdrop-blur transition-colors hover:bg-raise hover:text-ink"
        :title="isFullscreen ? 'Keluar layar penuh' : 'Layar penuh'"
        :aria-label="isFullscreen ? 'Keluar layar penuh' : 'Layar penuh'"
        @click.stop="toggleFullscreen"
      >
        <Minimize v-if="isFullscreen" class="h-4 w-4" />
        <Maximize v-else class="h-4 w-4" />
      </button>
    </div>

    <div class="flex h-12 shrink-0 items-center justify-between gap-3 border-t border-edge bg-panel px-3">
      <div class="flex items-center gap-1.5">
        <button
          type="button"
          class="flex h-8 w-8 items-center justify-center rounded-chip text-mist transition-colors hover:bg-raise hover:text-ink"
          title="Kembali ke awal"
          aria-label="Kembali ke awal"
          @click="emit('rewind')"
        >
          <RotateCcw class="h-4 w-4" />
        </button>
        <button
          type="button"
          class="flex h-9 w-9 items-center justify-center rounded-full bg-brand text-deep transition-transform hover:scale-105 active:scale-95"
          :title="isPlaying ? 'Jeda (Spasi)' : 'Putar (Spasi)'"
          :aria-label="isPlaying ? 'Jeda' : 'Putar'"
          @click="emit('toggle-play')"
        >
          <Pause v-if="isPlaying" class="h-4 w-4" />
          <Play v-else class="ml-0.5 h-4 w-4" />
        </button>
        <div class="ml-1 flex items-baseline gap-1 font-mono text-xs tabular-nums">
          <span class="text-ink">{{ formatTimecode(currentTime) }}</span>
          <span class="text-mist/60">/</span>
          <span class="text-mist">{{ formatTimecode(duration) }}</span>
        </div>
      </div>

      <div class="flex items-center gap-2 font-mono text-[10px] text-mist">
        <span class="hidden md:inline">{{ formatClock(currentTime) }} · {{ formatClock(duration) }}</span>
        <span class="hidden h-3 w-px bg-edge md:block"></span>
        <span class="hidden lg:inline">{{ aspectRatio }}</span>
        <span class="hidden h-3 w-px bg-edge lg:block"></span>
        <span class="hidden lg:inline">Spasi</span>
      </div>
    </div>

    <audio
      ref="audioEl"
      :src="arollStreamUrl || undefined"
      crossorigin="anonymous"
      preload="auto"
      class="hidden"
    ></audio>
  </section>
</template>
