<script setup>
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Film,
  LoaderCircle,
  Scissors,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
  Volume2,
  VolumeX,
  Waves,
} from 'lucide-vue-next'
import { TEXT_ALIGNMENTS, TEXT_FONTS, TEXT_PRESETS } from '../../utils/textOverlay'

defineProps({
  selectedClip: { type: Object, default: null },
  selectedAudioClip: { type: Object, default: null },
  selectedTextClip: { type: Object, default: null },
  brollFade: { type: Object, default: () => ({ fadeIn: 0, fadeOut: 0 }) },
  clipStart: { type: Number, default: 0 },
  clipEnd: { type: Number, default: 5 },
  isPatchingClip: { type: Boolean, default: false },
  isRegenerating: { type: Boolean, default: false },
  regenKeyword: { type: String, default: '' },
  alternativeResults: { type: Array, default: () => [] },
  isSearchingAlternatives: { type: Boolean, default: false },
})

const emit = defineEmits([
  'update:clipStart',
  'update:clipEnd',
  'update:regenKeyword',
  'patch',
  'regenerate',
  'delete',
  'search-alternatives',
  'use-alternative',
  'update:brollFade',
  'update:audioSetting',
  'split-audio',
  'delete-audio',
  'update:textSetting',
  'split-text',
  'delete-text',
])

const numberValue = (event) => {
  const value = Number(event.target.value)
  return Number.isFinite(value) ? value : 0
}

const fadeValue = (event) => Math.max(0, Number(event.target.value) || 0)

const clipVolume = (clip) => {
  const raw = Number(clip?.volume ?? 1)
  if (!Number.isFinite(raw)) return 1
  return Math.min(Math.max(raw > 2 ? raw / 100 : raw, 0), 2)
}

const volumePercent = (clip) => Math.round(clipVolume(clip) * 100)

const audioClipEnd = (clip) =>
  clip.start + Math.max(0, clip.offsetEnd - clip.offsetStart)

const textDuration = (clip) => Math.max(0, (clip?.end || 0) - (clip?.start || 0))
</script>

<template>
  <aside class="flex h-full min-h-0 w-full flex-col border-l border-edge bg-panel">
    <div class="flex h-11 shrink-0 items-center gap-2 border-b border-edge px-3">
      <SlidersHorizontal class="h-3.5 w-3.5 text-mist" />
      <span class="text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">
        {{
          selectedTextClip
            ? 'Properti teks'
            : selectedAudioClip
              ? 'Properti audio'
              : 'Properti klip'
        }}
      </span>
      <span
        v-if="selectedTextClip"
        class="ml-auto rounded-chip bg-teal-tape/20 px-1.5 py-0.5 font-mono text-[10px] text-teal-tape"
      >
        T1
      </span>
      <span
        v-else-if="selectedClip"
        class="ml-auto rounded-chip bg-brand/15 px-1.5 py-0.5 font-mono text-[10px] text-brand"
      >
        {{ selectedClip.track_layer }}
      </span>
      <span
        v-else-if="selectedAudioClip"
        class="ml-auto rounded-chip bg-brand/15 px-1.5 py-0.5 font-mono text-[10px] text-brand"
      >
        A1
      </span>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto ws-scroll p-3">
      <template v-if="selectedTextClip">
        <div class="space-y-3">
          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <p class="truncate text-sm font-medium text-ink">Overlay teks</p>
                <p class="mt-0.5 font-mono text-[10px] text-mist">
                  {{ selectedTextClip.start.toFixed(1) }}–{{ selectedTextClip.end.toFixed(1) }}s ·
                  {{ textDuration(selectedTextClip).toFixed(1) }}s
                </p>
              </div>
              <span class="shrink-0 rounded-chip border border-teal-tape/40 bg-teal-tape/15 px-1.5 py-0.5 text-[9px] uppercase text-teal-tape">
                Teks
              </span>
            </div>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="mb-2 flex items-center gap-1.5">
              <Type class="h-3.5 w-3.5 text-mist" />
              <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">Isi teks</span>
            </div>
            <textarea
              :value="selectedTextClip.text"
              rows="3"
              maxlength="500"
              placeholder="Tulis teks overlay..."
              class="w-full resize-none rounded-chip border border-edge bg-panel px-2 py-1.5 text-xs text-ink outline-none placeholder:text-mist/60 focus:border-brand"
              @input="emit('update:textSetting', { text: $event.target.value })"
            ></textarea>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="mb-2 flex items-center justify-between">
              <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">
                Waktu
              </span>
              <span class="font-mono text-[10px] text-mist">
                {{ textDuration(selectedTextClip).toFixed(1) }}s
              </span>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Mulai (s)</span>
                <input
                  :value="selectedTextClip.start"
                  type="number"
                  min="0"
                  step="0.1"
                  class="h-8 w-full rounded-chip border border-edge bg-panel px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand"
                  @input="emit('update:textSetting', { start: numberValue($event) })"
                />
              </label>
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Durasi (s)</span>
                <input
                  :value="textDuration(selectedTextClip)"
                  type="number"
                  min="0.2"
                  step="0.1"
                  class="h-8 w-full rounded-chip border border-edge bg-panel px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand"
                  @input="emit('update:textSetting', { duration: numberValue($event) })"
                />
              </label>
            </div>
            <div class="mt-2 grid grid-cols-2 gap-2">
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Posisi X (%)</span>
                <input
                  :value="selectedTextClip.x"
                  type="number"
                  min="0"
                  max="100"
                  step="1"
                  class="h-8 w-full rounded-chip border border-edge bg-panel px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand"
                  @input="emit('update:textSetting', { x: numberValue($event) })"
                />
              </label>
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Posisi Y (%)</span>
                <input
                  :value="selectedTextClip.y"
                  type="number"
                  min="0"
                  max="100"
                  step="1"
                  class="h-8 w-full rounded-chip border border-edge bg-panel px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand"
                  @input="emit('update:textSetting', { y: numberValue($event) })"
                />
              </label>
            </div>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <span class="mb-2 block text-[11px] font-semibold uppercase tracking-wide text-mist">
              Preset gaya
            </span>
            <div class="grid grid-cols-1 gap-1.5">
              <button
                v-for="preset in TEXT_PRESETS"
                :key="preset.key"
                type="button"
                class="flex h-8 items-center justify-between rounded-chip border px-2 text-[11px] transition-colors"
                :class="
                  selectedTextClip.preset === preset.key
                    ? 'border-brand bg-brand/15 text-brand'
                    : 'border-edge bg-panel text-ink hover:bg-edge'
                "
                @click="emit('update:textSetting', { ...preset.style, preset: preset.key })"
              >
                <span>{{ preset.label }}</span>
                <span class="font-mono text-[9px] opacity-70">{{ preset.key }}</span>
              </button>
            </div>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <span class="mb-2 block text-[11px] font-semibold uppercase tracking-wide text-mist">
              Tipografi
            </span>
            <label class="mb-2 block">
              <span class="mb-1 block text-[10px] text-mist">Font</span>
              <select
                :value="selectedTextClip.font"
                class="h-8 w-full rounded-chip border border-edge bg-panel px-2 text-xs text-ink outline-none focus:border-brand"
                @change="emit('update:textSetting', { font: $event.target.value })"
              >
                <option v-for="font in TEXT_FONTS" :key="font.value" :value="font.value">
                  {{ font.label }}
                </option>
              </select>
            </label>
            <div class="grid grid-cols-2 gap-2">
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Ukuran</span>
                <input
                  :value="selectedTextClip.fontSize"
                  type="number"
                  min="1"
                  max="40"
                  step="0.5"
                  class="h-8 w-full rounded-chip border border-edge bg-panel px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand"
                  @input="emit('update:textSetting', { fontSize: numberValue($event) })"
                />
              </label>
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Warna</span>
                <input
                  :value="selectedTextClip.color"
                  type="color"
                  class="h-8 w-full cursor-pointer rounded-chip border border-edge bg-panel px-1"
                  @input="emit('update:textSetting', { color: $event.target.value })"
                />
              </label>
            </div>
            <div class="mt-2 flex items-center gap-1">
              <button
                v-for="align in TEXT_ALIGNMENTS"
                :key="align.value"
                type="button"
                class="flex h-8 flex-1 items-center justify-center rounded-chip border transition-colors"
                :class="
                  selectedTextClip.align === align.value
                    ? 'border-brand bg-brand/15 text-brand'
                    : 'border-edge bg-panel text-mist hover:bg-edge hover:text-ink'
                "
                :title="`Rata ${align.label.toLowerCase()}`"
                @click="emit('update:textSetting', { align: align.value })"
              >
                <AlignLeft v-if="align.value === 'left'" class="h-3.5 w-3.5" />
                <AlignCenter v-else-if="align.value === 'center'" class="h-3.5 w-3.5" />
                <AlignRight v-else class="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                class="flex h-8 w-12 items-center justify-center rounded-chip border font-bold transition-colors"
                :class="
                  selectedTextClip.bold
                    ? 'border-brand bg-brand/15 text-brand'
                    : 'border-edge bg-panel text-mist hover:bg-edge hover:text-ink'
                "
                title="Tebal"
                @click="emit('update:textSetting', { bold: !selectedTextClip.bold })"
              >
                B
              </button>
            </div>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="mb-2 flex items-center justify-between">
              <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">
                Background
              </span>
              <button
                type="button"
                class="rounded-chip border px-2 py-0.5 text-[10px] font-medium transition-colors"
                :class="
                  selectedTextClip.background
                    ? 'border-brand bg-brand/15 text-brand'
                    : 'border-edge bg-panel text-mist hover:text-ink'
                "
                @click="emit('update:textSetting', { background: !selectedTextClip.background })"
              >
                {{ selectedTextClip.background ? 'Aktif' : 'Nonaktif' }}
              </button>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Warna latar</span>
                <input
                  :value="selectedTextClip.backgroundColor"
                  type="color"
                  :disabled="!selectedTextClip.background"
                  class="h-8 w-full cursor-pointer rounded-chip border border-edge bg-panel px-1 disabled:opacity-40"
                  @input="emit('update:textSetting', { backgroundColor: $event.target.value })"
                />
              </label>
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Opasitas</span>
                <input
                  :value="selectedTextClip.backgroundOpacity"
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  :disabled="!selectedTextClip.background"
                  class="h-8 w-full cursor-pointer accent-brand disabled:opacity-40"
                  @input="emit('update:textSetting', { backgroundOpacity: numberValue($event) })"
                />
              </label>
            </div>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="mb-2 flex items-center gap-1.5">
              <Waves class="h-3.5 w-3.5 text-mist" />
              <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">Animasi fade</span>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Fade in (s)</span>
                <input
                  :value="selectedTextClip.fadeIn"
                  type="number"
                  min="0"
                  step="0.1"
                  class="h-8 w-full rounded-chip border border-edge bg-panel px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand"
                  @input="emit('update:textSetting', { fadeIn: fadeValue($event) })"
                />
              </label>
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Fade out (s)</span>
                <input
                  :value="selectedTextClip.fadeOut"
                  type="number"
                  min="0"
                  step="0.1"
                  class="h-8 w-full rounded-chip border border-edge bg-panel px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand"
                  @input="emit('update:textSetting', { fadeOut: fadeValue($event) })"
                />
              </label>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <button
              type="button"
              class="flex h-9 items-center justify-center gap-1.5 rounded-chip border border-edge bg-raise text-xs font-medium text-ink transition-colors hover:bg-edge"
              @click="emit('split-text')"
            >
              <Scissors class="h-3.5 w-3.5" />
              Split (S)
            </button>
            <button
              type="button"
              class="flex h-9 items-center justify-center gap-1.5 rounded-chip border border-signal/40 bg-signal/10 text-xs font-medium text-signal transition-colors hover:bg-signal/20"
              @click="emit('delete-text')"
            >
              <Trash2 class="h-3.5 w-3.5" />
              Hapus
            </button>
          </div>
        </div>
      </template>

      <template v-else-if="selectedAudioClip">
        <div class="space-y-3">
          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <p class="truncate text-sm font-medium text-ink">{{ selectedAudioClip.name }}</p>
                <p class="mt-0.5 font-mono text-[10px] text-mist">
                  {{ selectedAudioClip.start.toFixed(1) }}–{{ audioClipEnd(selectedAudioClip).toFixed(1) }}s ·
                  sumber {{ selectedAudioClip.offsetStart.toFixed(1) }}–{{ selectedAudioClip.offsetEnd.toFixed(1) }}s
                </p>
              </div>
              <span class="shrink-0 rounded-chip border border-brand/40 bg-brand/15 px-1.5 py-0.5 text-[9px] uppercase text-brand">
                Audio
              </span>
            </div>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="mb-2 flex items-center gap-1.5">
              <Volume2 v-if="!selectedAudioClip.muted" class="h-3.5 w-3.5 text-mist" />
              <VolumeX v-else class="h-3.5 w-3.5 text-signal" />
              <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">Volume</span>
              <span class="ml-auto font-mono text-[10px] text-ink">
                {{ volumePercent(selectedAudioClip) }}%
              </span>
            </div>
            <input
              :value="clipVolume(selectedAudioClip)"
              type="range"
              min="0"
              max="2"
              step="0.01"
              class="h-1.5 w-full cursor-pointer accent-brand"
              @input="emit('update:audioSetting', { volume: numberValue($event) })"
            />
            <div class="mt-1 flex justify-between font-mono text-[9px] text-mist">
              <span>0%</span>
              <span>100%</span>
              <span>200%</span>
            </div>
            <button
              type="button"
              class="mt-2 flex h-8 w-full items-center justify-center gap-1.5 rounded-chip border border-edge bg-panel text-xs font-medium transition-colors hover:bg-edge"
              :class="selectedAudioClip.muted ? 'text-signal' : 'text-ink'"
              @click="emit('update:audioSetting', { muted: !selectedAudioClip.muted })"
            >
              <VolumeX v-if="selectedAudioClip.muted" class="h-3.5 w-3.5" />
              <Volume2 v-else class="h-3.5 w-3.5" />
              {{ selectedAudioClip.muted ? 'Buka mute' : 'Mute audio' }}
            </button>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="mb-2 flex items-center gap-1.5">
              <Waves class="h-3.5 w-3.5 text-mist" />
              <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">Fade</span>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Fade in (s)</span>
                <input
                  :value="selectedAudioClip.fadeIn"
                  type="number"
                  min="0"
                  step="0.1"
                  class="h-8 w-full rounded-chip border border-edge bg-panel px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand"
                  @input="emit('update:audioSetting', { fadeIn: fadeValue($event) })"
                />
              </label>
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Fade out (s)</span>
                <input
                  :value="selectedAudioClip.fadeOut"
                  type="number"
                  min="0"
                  step="0.1"
                  class="h-8 w-full rounded-chip border border-edge bg-panel px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand"
                  @input="emit('update:audioSetting', { fadeOut: fadeValue($event) })"
                />
              </label>
            </div>
            <p class="mt-2 text-[10px] leading-relaxed text-mist/80">
              Tarik handle di sudut klip audio atau isi durasi di sini.
            </p>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <button
              type="button"
              class="flex h-9 items-center justify-center gap-1.5 rounded-chip border border-edge bg-raise text-xs font-medium text-ink transition-colors hover:bg-edge"
              @click="emit('split-audio')"
            >
              <Scissors class="h-3.5 w-3.5" />
              Split (S)
            </button>
            <button
              type="button"
              class="flex h-9 items-center justify-center gap-1.5 rounded-chip border border-signal/40 bg-signal/10 text-xs font-medium text-signal transition-colors hover:bg-signal/20"
              @click="emit('delete-audio')"
            >
              <Trash2 class="h-3.5 w-3.5" />
              Hapus
            </button>
          </div>
        </div>
      </template>

      <template v-else-if="selectedClip">
        <div class="space-y-3">
          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <p class="truncate text-sm font-medium text-ink">
                  {{ selectedClip.b_roll?.search_query || selectedClip.asset?.title || 'Klip B-Roll' }}
                </p>
                <p class="mt-0.5 font-mono text-[10px] text-mist">
                  EDL {{ selectedClip.edl_id }} · {{ selectedClip.start_pos.toFixed(1) }}–{{ selectedClip.end_pos.toFixed(1) }}s
                </p>
              </div>
              <span
                class="shrink-0 rounded-chip border px-1.5 py-0.5 text-[9px] uppercase"
                :class="
                  selectedClip.asset_id
                    ? 'border-moss/40 bg-moss/15 text-moss'
                    : 'border-ochre/40 bg-ochre/15 text-ochre'
                "
              >
                {{ selectedClip.asset_id ? 'Internal' : 'Eksternal' }}
              </span>
            </div>
            <div v-if="selectedClip.b_roll?.mood" class="mt-2 flex items-center gap-1.5">
              <span class="text-[10px] uppercase tracking-wide text-mist">Mood</span>
              <span class="rounded-chip bg-ochre/15 px-1.5 py-0.5 text-[10px] text-ochre">
                {{ selectedClip.b_roll.mood }}
              </span>
            </div>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="mb-2 flex items-center justify-between">
              <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">
                Durasi &amp; posisi
              </span>
              <span class="font-mono text-[10px] text-mist">
                {{ Math.max(0, clipEnd - clipStart).toFixed(1) }}s
              </span>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Mulai (s)</span>
                <input
                  :value="clipStart"
                  type="number"
                  min="0"
                  step="0.1"
                  class="h-8 w-full rounded-chip border border-edge bg-panel px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand"
                  @input="emit('update:clipStart', numberValue($event))"
                />
              </label>
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Selesai (s)</span>
                <input
                  :value="clipEnd"
                  type="number"
                  min="0.1"
                  step="0.1"
                  class="h-8 w-full rounded-chip border border-edge bg-panel px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand"
                  @input="emit('update:clipEnd', numberValue($event))"
                />
              </label>
            </div>
            <button
              type="button"
              class="mt-2 flex h-8 w-full items-center justify-center gap-1.5 rounded-chip bg-brand text-xs font-semibold text-deep transition-colors hover:brightness-110 disabled:opacity-50"
              :disabled="isPatchingClip"
              @click="emit('patch')"
            >
              <LoaderCircle v-if="isPatchingClip" class="h-3.5 w-3.5 animate-spin" />
              {{ isPatchingClip ? 'Menyimpan...' : 'Simpan posisi' }}
            </button>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="mb-2 flex items-center gap-1.5">
              <Waves class="h-3.5 w-3.5 text-mist" />
              <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">Fade visual</span>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Fade in (s)</span>
                <input
                  :value="brollFade.fadeIn"
                  type="number"
                  min="0"
                  step="0.1"
                  class="h-8 w-full rounded-chip border border-edge bg-panel px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand"
                  @input="emit('update:brollFade', { key: 'fadeIn', value: fadeValue($event) })"
                />
              </label>
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Fade out (s)</span>
                <input
                  :value="brollFade.fadeOut"
                  type="number"
                  min="0"
                  step="0.1"
                  class="h-8 w-full rounded-chip border border-edge bg-panel px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand"
                  @input="emit('update:brollFade', { key: 'fadeOut', value: fadeValue($event) })"
                />
              </label>
            </div>
            <p class="mt-2 text-[10px] leading-relaxed text-mist/80">
              Opacity klip B-Roll memudar di awal dan akhir saat diputar.
            </p>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="mb-2 flex items-center gap-1.5">
              <Sparkles class="h-3.5 w-3.5 text-brand" />
              <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">
                Ganti B-Roll
              </span>
            </div>
            <div class="flex gap-1.5">
              <input
                :value="regenKeyword"
                type="text"
                placeholder="Kata kunci alternatif..."
                class="h-8 min-w-0 flex-1 rounded-chip border border-edge bg-panel px-2 text-xs text-ink outline-none placeholder:text-mist/60 focus:border-brand"
                @input="emit('update:regenKeyword', $event.target.value)"
              />
              <button
                type="button"
                class="flex h-8 w-8 shrink-0 items-center justify-center rounded-chip border border-edge bg-panel text-mist transition-colors hover:bg-edge hover:text-ink disabled:opacity-50"
                title="Cari alternatif"
                aria-label="Cari alternatif"
                :disabled="isSearchingAlternatives"
                @click="emit('search-alternatives')"
              >
                <LoaderCircle v-if="isSearchingAlternatives" class="h-3.5 w-3.5 animate-spin" />
                <Search v-else class="h-3.5 w-3.5" />
              </button>
            </div>

            <div v-if="alternativeResults.length" class="mt-2 grid grid-cols-2 gap-1.5">
              <button
                v-for="item in alternativeResults.slice(0, 4)"
                :key="`${item.source}-${item.id}`"
                type="button"
                class="group overflow-hidden rounded-chip border border-edge bg-panel text-left transition-colors hover:border-brand"
                :title="`Ganti dengan ${item.title}`"
                @click="emit('use-alternative', item)"
              >
                <div class="relative aspect-video bg-deep">
                  <img
                    v-if="item.thumbnail_url"
                    :src="item.thumbnail_url"
                    :alt="item.title"
                    class="h-full w-full object-cover"
                    loading="lazy"
                  />
                  <span
                    v-else
                    class="flex h-full w-full items-center justify-center text-mist"
                  >
                    <Film class="h-4 w-4" />
                  </span>
                  <span class="absolute inset-0 flex items-center justify-center bg-deep/50 opacity-0 transition-opacity group-hover:opacity-100">
                    <span class="rounded-chip bg-brand px-1.5 py-0.5 text-[9px] font-semibold text-deep">
                      Pakai
                    </span>
                  </span>
                </div>
                <p class="truncate px-1.5 py-1 text-[9px] text-mist">
                  {{ item.title || 'Alternatif' }}
                </p>
              </button>
            </div>

            <button
              type="button"
              class="mt-2 flex h-8 w-full items-center justify-center gap-1.5 rounded-chip border border-edge bg-panel text-xs font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
              :disabled="isRegenerating"
              @click="emit('regenerate')"
            >
              <LoaderCircle v-if="isRegenerating" class="h-3.5 w-3.5 animate-spin" />
              <Sparkles v-else class="h-3.5 w-3.5 text-brand" />
              {{ isRegenerating ? 'Memproses...' : 'Ganti dengan hasil teratas' }}
            </button>
          </div>

          <button
            type="button"
            class="flex h-9 w-full items-center justify-center gap-1.5 rounded-chip border border-signal/40 bg-signal/10 text-xs font-medium text-signal transition-colors hover:bg-signal/20"
            @click="emit('delete')"
          >
            <Trash2 class="h-3.5 w-3.5" />
            Hapus klip
          </button>
        </div>
      </template>

      <div v-else class="flex h-full flex-col items-center justify-center px-4 text-center">
        <div class="mb-3 flex h-11 w-11 items-center justify-center rounded-card border border-edge bg-raise text-mist">
          <SlidersHorizontal class="h-5 w-5" />
        </div>
        <p class="text-sm font-medium text-ink">Belum ada klip terpilih</p>
        <p class="mt-1 max-w-[220px] text-[11px] leading-relaxed text-mist">
          Pilih klip B-Roll atau klip audio di timeline untuk mengatur durasi,
          volume, fade, dan lainnya.
        </p>
      </div>
    </div>
  </aside>
</template>
