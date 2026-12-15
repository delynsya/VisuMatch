<script setup>
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Blend,
  ExternalLink,
  Film,
  Info,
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
import { resolveTransitionPreset } from '../../utils/transitions'
import {
  isAttributionRequired,
  isShareAlike,
  licenseLabel,
  safeExternalUrl,
  safeMediaUrl,
  sourceLabel,
  stripExternalText,
} from '../../utils/externalText'
import { describeBrollClip } from '../../utils/brollMatch'

const props = defineProps({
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
  clipSettings: { type: Object, default: null },
  transition: { type: Object, default: null },
  transitionMax: { type: Number, default: 2 },
})

const emit = defineEmits([
  'update:clipStart',
  'update:clipEnd',
  'update:transitionDuration',
  'remove-transition',
  'update:regenKeyword',
  'patch',
  'regenerate',
  'delete',
  'search-alternatives',
  'use-alternative',
  'update:clipSettings',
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

const fadeValue = (event) => Math.min(5, Math.max(0, Number(event.target.value) || 0))

const fadeSliderValue = (value) =>
  Math.min(5, Math.max(0, Number(value) || 0))

const fadeSeconds = (value) => fadeSliderValue(value).toFixed(1)

const clipVolume = (clip) => {
  const raw = Number(clip?.volume ?? 1)
  if (!Number.isFinite(raw)) return 1
  return Math.min(Math.max(raw > 2 ? raw / 100 : raw, 0), 2)
}

const volumePercent = (clip) => Math.round(clipVolume(clip) * 100)

const audioClipEnd = (clip) =>
  clip.start + Math.max(0, clip.offsetEnd - clip.offsetStart)

const textDuration = (clip) => Math.max(0, (clip?.end || 0) - (clip?.start || 0))

const clipSetting = (key, fallback) =>
  Number(props.clipSettings?.[key] ?? fallback)

const transitionLabel = (value) =>
  value?.type ? resolveTransitionPreset(value.type).label : ''

const transitionDuration = (value) =>
  Math.min(
    Math.max(Number(value) || 0.2, 0.2),
    Math.max(0.2, Number(props.transitionMax) || 2),
  )

const transitionSeconds = (value) => transitionDuration(value).toFixed(1)

const brollTitle = () => stripExternalText(props.selectedClip?.b_roll?.title, 160)
const brollClip = () => {
  const broll = props.selectedClip?.b_roll
  if (!broll) return null
  return describeBrollClip(broll)
}
const brollMatchReason = () => brollClip()?.cocokKarena || '—'
const brollCreator = () => stripExternalText(props.selectedClip?.b_roll?.creator, 160)
const brollLicense = () => licenseLabel(props.selectedClip?.b_roll)
const brollLicenseUrl = () => safeExternalUrl(props.selectedClip?.b_roll?.license_url)
const brollSourceUrl = () => safeExternalUrl(props.selectedClip?.b_roll?.source_page_url)
const brollRightsNotice = () => stripExternalText(props.selectedClip?.b_roll?.rights_notice, 300)
const brollProvider = () => sourceLabel(props.selectedClip?.b_roll?.provider)
const brollNeedsAttribution = () => isAttributionRequired(props.selectedClip?.b_roll)
const brollShareAlike = () => isShareAlike(props.selectedClip?.b_roll)
const hasBrollMetadata = () =>
  Boolean(
    props.selectedClip?.b_roll &&
      (brollTitle() ||
        brollCreator() ||
        brollLicense() ||
        brollSourceUrl() ||
        brollRightsNotice()),
  )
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
            <div class="space-y-2">
              <label class="block">
                <div class="mb-1 flex items-center justify-between text-[10px] text-mist">
                  <span>Fade in</span>
                  <span class="font-mono text-ink">{{ fadeSeconds(selectedTextClip.fadeIn) }}s</span>
                </div>
                <input
                  :value="fadeSliderValue(selectedTextClip.fadeIn)"
                  type="range"
                  min="0"
                  max="5"
                  step="0.1"
                  class="h-1.5 w-full cursor-pointer accent-brand"
                  @input="emit('update:textSetting', { fadeIn: fadeValue($event) })"
                />
              </label>
              <label class="block">
                <div class="mb-1 flex items-center justify-between text-[10px] text-mist">
                  <span>Fade out</span>
                  <span class="font-mono text-ink">{{ fadeSeconds(selectedTextClip.fadeOut) }}s</span>
                </div>
                <input
                  :value="fadeSliderValue(selectedTextClip.fadeOut)"
                  type="range"
                  min="0"
                  max="5"
                  step="0.1"
                  class="h-1.5 w-full cursor-pointer accent-brand"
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
            <div class="space-y-2">
              <label class="block">
                <div class="mb-1 flex items-center justify-between text-[10px] text-mist">
                  <span>Fade in</span>
                  <span class="font-mono text-ink">{{ fadeSeconds(selectedAudioClip.fadeIn) }}s</span>
                </div>
                <input
                  :value="fadeSliderValue(selectedAudioClip.fadeIn)"
                  type="range"
                  min="0"
                  max="5"
                  step="0.1"
                  class="h-1.5 w-full cursor-pointer accent-brand"
                  @input="emit('update:audioSetting', { fadeIn: fadeValue($event) })"
                />
              </label>
              <label class="block">
                <div class="mb-1 flex items-center justify-between text-[10px] text-mist">
                  <span>Fade out</span>
                  <span class="font-mono text-ink">{{ fadeSeconds(selectedAudioClip.fadeOut) }}s</span>
                </div>
                <input
                  :value="fadeSliderValue(selectedAudioClip.fadeOut)"
                  type="range"
                  min="0"
                  max="5"
                  step="0.1"
                  class="h-1.5 w-full cursor-pointer accent-brand"
                  @input="emit('update:audioSetting', { fadeOut: fadeValue($event) })"
                />
              </label>
            </div>
            <p class="mt-2 text-[10px] leading-relaxed text-mist/80">
              Geser slider atau tarik handle di sudut klip audio.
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
                  {{
                    selectedClip.b_roll?.title ||
                    selectedClip.user_clip?.display_name ||
                    selectedClip.asset?.title ||
                    selectedClip.b_roll?.search_query ||
                    'Klip B-Roll'
                  }}
                </p>
                <p class="mt-0.5 font-mono text-[10px] text-mist">
                  EDL {{ selectedClip.edl_id }} · {{ selectedClip.start_pos.toFixed(1) }}–{{ selectedClip.end_pos.toFixed(1) }}s
                </p>
              </div>
              <span
                class="shrink-0 rounded-chip border px-1.5 py-0.5 text-[9px] uppercase"
                :class="
                  selectedClip.user_clip
                    ? 'border-brand/40 bg-brand/15 text-brand'
                    : selectedClip.asset_id
                      ? 'border-moss/40 bg-moss/15 text-moss'
                      : 'border-ochre/40 bg-ochre/15 text-ochre'
                "
              >
                {{ selectedClip.user_clip ? 'Klip saya' : selectedClip.asset_id ? 'Internal' : 'Eksternal' }}
              </span>
            </div>
            <div v-if="selectedClip.b_roll?.mood" class="mt-2 flex items-center gap-1.5">
              <span class="text-[10px] uppercase tracking-wide text-mist">Mood</span>
              <span class="rounded-chip bg-ochre/15 px-1.5 py-0.5 text-[10px] text-ochre">
                {{ selectedClip.b_roll.mood }}
              </span>
            </div>
            <div
              v-if="!selectedClip.user_clip"
              class="mt-2 space-y-1 rounded-chip bg-deep/40 px-2 py-1.5 text-[10px] leading-relaxed"
            >
              <p class="text-mist">
                Keyword utama:
                <span class="break-words font-medium text-ink">
                  {{ brollClip()?.keywordUtama || '—' }}
                </span>
              </p>
              <p class="text-mist">
                Query yang dipakai:
                <span class="break-words font-medium text-ink">
                  {{ brollClip()?.queryDipakai || '—' }}
                </span>
              </p>
              <p class="flex flex-wrap items-center gap-1.5 text-mist">
                <span>
                  Tingkat kecocokan:
                  <span
                    class="font-medium"
                    :class="brollClip()?.level === 'langsung' ? 'text-brand' : 'text-ochre'"
                  >
                    {{ brollClip()?.level || '—' }}
                  </span>
                </span>
                <span
                  v-if="brollClip()?.badge"
                  class="rounded-chip border border-ochre/50 bg-ochre/10 px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide text-ochre"
                >
                  {{ brollClip().badge }}
                </span>
              </p>
              <p class="text-mist">
                Cocok karena:
                <span class="break-words font-medium text-ink">{{ brollMatchReason() }}</span>
              </p>
              <p class="text-mist">
                Judul asli:
                <span class="break-words font-medium text-ink">
                  {{ brollTitle() || '—' }}
                </span>
              </p>
              <p class="text-mist">
                Tags asli:
                <span class="break-words font-medium text-ink">
                  {{ selectedClip.b_roll?.tags || '—' }}
                </span>
              </p>
            </div>
          </div>

          <div
            v-if="hasBrollMetadata()"
            class="rounded-card border border-edge bg-raise/50 p-3"
          >
            <div class="mb-2 flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5">
                <Info class="h-3.5 w-3.5 text-mist" />
                <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">
                  Sumber &amp; lisensi
                </span>
              </div>
              <span class="rounded-chip border border-edge bg-panel px-1.5 py-0.5 text-[9px] text-mist">
                {{ brollProvider() }}
              </span>
            </div>

            <div class="space-y-1.5 text-[10px] leading-relaxed">
              <p v-if="brollTitle()" class="break-words text-mist">
                Judul: <span class="font-medium text-ink">{{ brollTitle() }}</span>
              </p>
              <p v-if="brollCreator()" class="break-words text-mist">
                Pembuat: <span class="font-medium text-ink">{{ brollCreator() }}</span>
              </p>
              <p v-if="brollLicense()" class="break-words text-mist">
                Lisensi:
                <a
                  v-if="brollLicenseUrl()"
                  :href="brollLicenseUrl()"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="inline-flex items-center gap-0.5 font-medium text-brand underline hover:brightness-125"
                >
                  {{ brollLicense() }}
                  <ExternalLink class="h-2.5 w-2.5" />
                </a>
                <span v-else class="font-medium text-ink">{{ brollLicense() }}</span>
              </p>
              <p v-if="brollSourceUrl()" class="break-words text-mist">
                Halaman sumber:
                <a
                  :href="brollSourceUrl()"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="inline-flex items-center gap-0.5 font-medium text-brand underline hover:brightness-125"
                >
                  Buka sumber
                  <ExternalLink class="h-2.5 w-2.5" />
                </a>
              </p>
            </div>

            <div class="mt-2 flex flex-wrap gap-1">
              <span
                v-if="brollNeedsAttribution()"
                class="rounded-chip border border-ochre/50 bg-ochre/10 px-1.5 py-0.5 text-[9px] font-medium text-ochre"
              >
                Perlu atribusi
              </span>
              <span
                v-if="brollShareAlike()"
                class="rounded-chip border border-signal/50 bg-signal/10 px-1.5 py-0.5 text-[9px] font-medium text-signal"
              >
                CC BY-SA · share alike
              </span>
            </div>

            <p
              v-if="brollRightsNotice()"
              class="mt-2 rounded-chip bg-deep/40 px-2 py-1.5 text-[10px] leading-relaxed text-ochre/90"
            >
              {{ brollRightsNotice() }}
            </p>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="mb-2 flex items-center gap-1.5">
              <Waves class="h-3.5 w-3.5 text-mist" />
              <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">Fade visual</span>
            </div>
            <div class="space-y-2">
              <label class="block">
                <div class="mb-1 flex items-center justify-between text-[10px] text-mist">
                  <span>Fade in</span>
                  <span class="font-mono text-ink">{{ fadeSeconds(brollFade.fadeIn) }}s</span>
                </div>
                <input
                  :value="fadeSliderValue(brollFade.fadeIn)"
                  type="range"
                  min="0"
                  max="5"
                  step="0.1"
                  class="h-1.5 w-full cursor-pointer accent-brand"
                  @input="emit('update:brollFade', { key: 'fadeIn', value: fadeValue($event) })"
                />
              </label>
              <label class="block">
                <div class="mb-1 flex items-center justify-between text-[10px] text-mist">
                  <span>Fade out</span>
                  <span class="font-mono text-ink">{{ fadeSeconds(brollFade.fadeOut) }}s</span>
                </div>
                <input
                  :value="fadeSliderValue(brollFade.fadeOut)"
                  type="range"
                  min="0"
                  max="5"
                  step="0.1"
                  class="h-1.5 w-full cursor-pointer accent-brand"
                  @input="emit('update:brollFade', { key: 'fadeOut', value: fadeValue($event) })"
                />
              </label>
            </div>
            <p class="mt-2 text-[10px] leading-relaxed text-mist/80">
              Opacity klip B-Roll memudar di awal dan akhir saat diputar.
            </p>
          </div>

          <div
            v-if="transition"
            class="rounded-card border border-edge bg-raise/50 p-3"
          >
            <div class="mb-2 flex items-center justify-between">
              <div class="flex items-center gap-1.5">
                <Blend class="h-3.5 w-3.5 text-brand" />
                <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">
                  Transisi
                </span>
              </div>
              <span class="rounded-chip bg-brand/15 px-1.5 py-0.5 text-[9px] text-brand">
                {{ transitionLabel(transition) }}
              </span>
            </div>
            <div class="mb-1 flex items-center justify-between text-[10px] text-mist">
              <span>Durasi</span>
              <span class="font-mono text-ink">
                {{ transitionSeconds(transition.duration) }}s
              </span>
            </div>
            <input
              :value="transitionDuration(transition.duration)"
              type="range"
              min="0.2"
              :max="Math.max(0.2, transitionMax)"
              step="0.1"
              class="h-1.5 w-full cursor-pointer accent-brand"
              @input="emit('update:transitionDuration', numberValue($event))"
            />
            <div class="mt-1 flex justify-between font-mono text-[9px] text-mist">
              <span>0.2s</span>
              <span>{{ Math.max(0.2, transitionMax).toFixed(1) }}s</span>
            </div>
            <button
              type="button"
              class="mt-2 flex h-8 w-full items-center justify-center gap-1.5 rounded-chip border border-signal/40 bg-signal/10 text-[11px] font-medium text-signal transition-colors hover:bg-signal/20"
              @click="emit('remove-transition')"
            >
              <Trash2 class="h-3.5 w-3.5" />
              Hapus transisi
            </button>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="mb-2 flex items-center justify-between">
              <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">
                Layer &amp; opacity
              </span>
              <span class="font-mono text-[10px] text-ink">
                {{ Math.round(clipSetting('opacity', 1) * 100) }}%
              </span>
            </div>
            <label class="mb-2 block">
              <span class="mb-1 block text-[10px] text-mist">Opacity</span>
              <input
                :value="clipSetting('opacity', 1)"
                type="range"
                min="0"
                max="1"
                step="0.01"
                class="h-1.5 w-full cursor-pointer accent-brand"
                @input="emit('update:clipSettings', { id: selectedClip.edl_id, patch: { opacity: numberValue($event) } })"
              />
            </label>
            <label class="mt-2 block">
              <div class="mb-1 flex items-center justify-between text-[10px] text-mist">
                <span>Skala / PiP</span>
                <span class="font-mono text-ink">
                  {{ Math.round(clipSetting('scale', 1) * 100) }}%
                </span>
              </div>
              <input
                :value="clipSetting('scale', 1)"
                type="range"
                min="0.1"
                max="2"
                step="0.01"
                class="h-1.5 w-full cursor-pointer accent-brand"
                @input="emit('update:clipSettings', { id: selectedClip.edl_id, patch: { scale: numberValue($event) } })"
              />
            </label>
            <p class="mt-2 text-[10px] leading-relaxed text-mist/80">
              Geser klip di preview untuk memindahkan, tarik handle sudut untuk skala.
            </p>
          </div>

          <div v-if="!selectedClip.user_clip" class="rounded-card border border-edge bg-raise/50 p-3">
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
                v-for="item in alternativeResults.slice(0, 6)"
                :key="`${item.source}-${item.id}`"
                type="button"
                class="group overflow-hidden rounded-chip border border-edge bg-panel text-left transition-colors hover:border-brand"
                :title="`Ganti dengan ${item.title}`"
                @click="emit('use-alternative', item)"
              >
                <div class="relative aspect-video bg-deep">
                  <img
                    v-if="safeMediaUrl(item.thumbnail_url)"
                    :src="safeMediaUrl(item.thumbnail_url)"
                    :alt="stripExternalText(item.title, 80)"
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
                  {{ stripExternalText(item.title, 80) || 'Alternatif' }}
                </p>
                <p v-if="item.tags?.length" class="truncate px-1.5 pb-1 text-[8px] text-mist/70">
                  {{ item.tags.slice(0, 4).join(', ') }}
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
          Pilih klip B-Roll atau klip audio di timeline untuk mengatur volume,
          fade, opacity, dan lainnya.
        </p>
      </div>
    </div>
  </aside>
</template>
