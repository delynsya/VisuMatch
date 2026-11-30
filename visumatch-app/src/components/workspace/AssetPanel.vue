<script setup>
import { computed, ref } from 'vue'
import {
  Film,
  FolderArchive,
  LoaderCircle,
  Music,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Type,
  Upload,
  WandSparkles,
} from 'lucide-vue-next'
import WaveformBars from './WaveformBars.vue'
import { isAudioFileName, resolveClipPreviewUrl } from '../../utils/media'
import { TEXT_PRESETS } from '../../utils/textOverlay'

const props = defineProps({
  activeTab: { type: String, default: 'ai' },
  searchQuery: { type: String, default: '' },
  searchSource: { type: String, default: 'all' },
  isSearching: { type: Boolean, default: false },
  searchResults: { type: Array, default: () => [] },
  searchWarnings: { type: Array, default: () => [] },
  aiClips: { type: Array, default: () => [] },
  internalAssets: { type: Array, default: () => [] },
  isLoadingInternal: { type: Boolean, default: false },
  addingClipId: { type: [String, Number, null], default: null },
  arollMedia: { type: Object, default: null },
  selectedClip: { type: Object, default: null },
  isGeneratingBroll: { type: Boolean, default: false },
  textClips: { type: Array, default: () => [] },
  selectedTextClip: { type: Object, default: null },
  isAutoCaptioning: { type: Boolean, default: false },
  captionDrafts: { type: Array, default: () => [] },
  captionLanguage: { type: String, default: 'id' },
  captionPreset: { type: String, default: 'classic-bottom' },
  captionMessage: { type: String, default: '' },
  captionError: { type: String, default: '' },
})

const emit = defineEmits([
  'update:activeTab',
  'update:searchQuery',
  'update:searchSource',
  'search',
  'add-item',
  'add-internal',
  'refresh-internal',
  'open-ai',
  'select-clip',
  'upload-aroll',
  'add-text',
  'auto-caption',
  'apply-captions',
  'update:captionLanguage',
  'update:captionPreset',
  'update:captionDraft',
  'select-text',
])

const searchInput = ref(null)

const tabs = [
  { key: 'ai', label: 'AI', icon: Sparkles },
  { key: 'search', label: 'Cari', icon: Search },
  { key: 'audio', label: 'Audio', icon: Music },
  { key: 'text', label: 'Teks', icon: Type },
]

const audioAssets = computed(() =>
  props.internalAssets.filter((asset) =>
    isAudioFileName(asset.file_name || asset.title || asset.file_type),
  ),
)

const sourceOptions = [
  { value: 'all', label: 'Semua' },
  { value: 'external', label: 'Eksternal' },
  { value: 'internal', label: 'Internal' },
]

const focusSearch = () => {
  requestAnimationFrame(() => searchInput.value?.focus())
}

defineExpose({ focusSearch })

const setTab = (tab) => {
  emit('update:activeTab', tab)
  if (tab === 'search') focusSearch()
}

const searchItemPayload = (item) => {
  if (item.source === 'internal' || item.asset_id) {
    return {
      kind: 'internal',
      asset_id: item.asset_id || item.id,
      title: item.title,
    }
  }
  return {
    kind: 'external',
    provider: item.provider || 'pexels',
    external_id: String(item.id),
    preview_url: item.preview_url || item.thumbnail_url,
    q: props.searchQuery || item.title,
    title: item.title,
  }
}

const aiClipPayload = (clip) => {
  if (clip.asset_id) {
    return {
      kind: 'internal',
      asset_id: clip.asset_id,
      title: clip.asset?.title || 'Aset internal',
    }
  }
  return {
    kind: 'external',
    provider: clip.b_roll?.provider || 'pexels',
    preview_url: clip.b_roll?.source_url,
    q: clip.b_roll?.search_query || 'b-roll',
    title: clip.b_roll?.search_query || 'Klip AI',
  }
}

const internalPayload = (asset) => ({
  kind: 'internal',
  asset_id: asset.asset_id,
  title: asset.title,
})

const onDragStart = (event, payload) => {
  const data = JSON.stringify(payload)
  event.dataTransfer?.setData('application/x-visumatch-asset', data)
  event.dataTransfer?.setData('text/plain', data)
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'copy'
  }
}

const addSearchItem = (item) => {
  emit('add-item', searchItemPayload(item))
}

const addAiClip = (clip) => {
  emit('add-item', aiClipPayload(clip))
}

const addAudioAsset = (asset) => {
  emit('add-internal', asset)
}

const isAdding = (id) => String(props.addingClipId) === String(id)
</script>

<template>
  <aside class="flex h-full min-h-0 w-full flex-col border-r border-edge bg-panel">
    <div class="flex h-11 shrink-0 items-center justify-between px-3">
      <span class="text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">
        Pustaka aset
      </span>
      <button
        type="button"
        class="flex h-7 w-7 items-center justify-center rounded-chip text-mist transition-colors hover:bg-raise hover:text-ink"
        title="Segarkan aset internal"
        aria-label="Segarkan aset internal"
        @click="emit('refresh-internal')"
      >
        <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': isLoadingInternal }" />
      </button>
    </div>

    <div class="mx-2 grid shrink-0 grid-cols-4 gap-1 rounded-card bg-deep/60 p-1">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        type="button"
        class="flex h-8 items-center justify-center gap-1.5 rounded-chip text-[11px] font-medium transition-colors"
        :class="
          activeTab === tab.key
            ? 'bg-raise text-ink shadow-sm'
            : 'text-mist hover:text-ink'
        "
        @click="setTab(tab.key)"
      >
        <component :is="tab.icon" class="h-3.5 w-3.5" :class="{ 'text-brand': activeTab === tab.key }" />
        <span>{{ tab.label }}</span>
      </button>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto ws-scroll">
      <div v-if="activeTab === 'ai'" class="space-y-3 p-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <p class="text-sm font-medium text-ink">Hasil AI</p>
            <p class="text-[11px] text-mist">{{ aiClips.length }} klip di track V2</p>
          </div>
          <button
            type="button"
            class="flex h-8 items-center gap-1.5 rounded-chip border border-brand/40 bg-brand/15 px-2.5 text-[11px] font-medium text-brand transition-colors hover:bg-brand/25"
            @click="emit('open-ai')"
          >
            <WandSparkles class="h-3.5 w-3.5" />
            <span>Buat</span>
          </button>
        </div>

        <div v-if="isGeneratingBroll" class="flex items-center gap-2 rounded-card border border-edge bg-raise/60 p-3">
          <LoaderCircle class="h-4 w-4 animate-spin text-brand" />
          <span class="text-xs text-mist">Menyusun B-Roll AI...</span>
        </div>

        <div v-else-if="aiClips.length === 0" class="rounded-card border border-dashed border-edge p-6 text-center">
          <Sparkles class="mx-auto mb-2 h-6 w-6 text-mist" />
          <p class="text-sm font-medium text-ink">Belum ada B-Roll AI</p>
          <p class="mt-1 text-[11px] leading-relaxed text-mist">
            Buat B-Roll otomatis dari audio, lalu sunting hasilnya di timeline.
          </p>
        </div>

        <div v-else class="grid grid-cols-2 gap-2">
          <div
            v-for="clip in aiClips"
            :key="clip.edl_id"
            draggable="true"
            class="group relative cursor-grab overflow-hidden rounded-card border bg-raise transition-colors active:cursor-grabbing"
            :class="
              selectedClip?.edl_id === clip.edl_id
                ? 'border-brand'
                : 'border-edge hover:border-mist/60'
            "
            @dragstart="onDragStart($event, aiClipPayload(clip))"
            @click="emit('select-clip', clip)"
          >
            <div class="relative aspect-video overflow-hidden bg-deep">
              <video
                v-if="resolveClipPreviewUrl(clip)"
                :src="resolveClipPreviewUrl(clip)"
                class="h-full w-full object-cover opacity-90"
                muted
                playsinline
                preload="metadata"
              ></video>
              <div v-else class="flex h-full w-full items-center justify-center">
                <Film class="h-5 w-5 text-mist" />
              </div>
              <span class="absolute left-1.5 top-1.5 rounded-chip bg-deep/85 px-1.5 py-0.5 text-[9px] uppercase text-mist">
                {{ clip.b_roll?.mood || 'AI' }}
              </span>
              <span class="absolute bottom-1.5 right-1.5 rounded-chip bg-deep/85 px-1.5 py-0.5 font-mono text-[10px] text-ink">
                {{ (clip.end_pos - clip.start_pos).toFixed(1) }}s
              </span>
              <button
                type="button"
                class="absolute inset-0 flex items-center justify-center bg-deep/40 opacity-0 transition-opacity group-hover:opacity-100"
                title="Tambahkan duplikat ke timeline"
                aria-label="Tambahkan duplikat ke timeline"
                @click.stop="addAiClip(clip)"
              >
                <span class="flex h-7 w-7 items-center justify-center rounded-full bg-brand text-deep">
                  <Plus class="h-4 w-4" />
                </span>
              </button>
            </div>
            <p class="truncate px-2 py-1.5 text-[11px] text-ink">
              {{ clip.b_roll?.search_query || clip.asset?.title || 'Klip AI' }}
            </p>
          </div>
        </div>
      </div>

      <div v-else-if="activeTab === 'search'" class="flex min-h-full flex-col">
        <div class="space-y-2 border-b border-edge p-3">
          <div class="flex gap-1.5">
            <div class="relative flex-1">
              <Search class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-mist" />
              <input
                ref="searchInput"
                :value="searchQuery"
                type="text"
                placeholder="Cari klip stok..."
                class="h-9 w-full rounded-chip border border-edge bg-raise pl-8 pr-2 text-xs text-ink outline-none placeholder:text-mist/60 focus:border-brand"
                @input="emit('update:searchQuery', $event.target.value)"
                @keyup.enter="emit('search')"
              />
            </div>
            <button
              type="button"
              class="h-9 rounded-chip border border-edge bg-raise px-3 text-xs font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
              :disabled="isSearching"
              @click="emit('search')"
            >
              Cari
            </button>
          </div>

          <div class="flex items-center gap-1">
            <button
              v-for="option in sourceOptions"
              :key="option.value"
              type="button"
              class="flex-1 rounded-chip px-2 py-1 text-[10px] font-medium transition-colors"
              :class="
                searchSource === option.value
                  ? 'bg-brand/20 text-brand'
                  : 'text-mist hover:bg-raise hover:text-ink'
              "
              @click="emit('update:searchSource', option.value)"
            >
              {{ option.label }}
            </button>
          </div>

          <div v-if="searchWarnings.length" class="space-y-1 rounded-chip bg-raise/70 p-2 text-[10px] leading-relaxed text-ochre">
            <p v-for="warning in searchWarnings" :key="warning">{{ warning }}</p>
          </div>
        </div>

        <div class="flex-1 p-3">
          <div v-if="isSearching" class="flex flex-col items-center gap-2 py-12 text-mist">
            <LoaderCircle class="h-5 w-5 animate-spin text-brand" />
            <span class="text-xs">Mencari klip B-Roll...</span>
          </div>

          <div v-else-if="searchResults.length === 0" class="py-12 text-center">
            <Search class="mx-auto mb-2 h-6 w-6 text-mist" />
            <p class="text-sm font-medium text-ink">Belum ada hasil</p>
            <p class="mt-1 text-[11px] leading-relaxed text-mist">
              Telusuri katalog Pexels, Pixabay, atau aset studio internal.
            </p>
          </div>

          <div v-else class="grid grid-cols-2 gap-2">
            <div
              v-for="item in searchResults"
              :key="`${item.source}-${item.id}`"
              draggable="true"
              class="group cursor-grab overflow-hidden rounded-card border border-edge bg-raise transition-colors hover:border-mist/60 active:cursor-grabbing"
              @dragstart="onDragStart($event, searchItemPayload(item))"
              @click="addSearchItem(item)"
            >
              <div class="relative aspect-video overflow-hidden bg-deep">
                <img
                  v-if="item.thumbnail_url"
                  :src="item.thumbnail_url"
                  :alt="item.title"
                  class="h-full w-full object-cover"
                  loading="lazy"
                />
                <div v-else class="flex h-full w-full items-center justify-center">
                  <Film class="h-5 w-5 text-mist" />
                </div>
                <span class="absolute left-1.5 top-1.5 rounded-chip bg-deep/85 px-1.5 py-0.5 text-[9px] uppercase text-mist">
                  {{ item.provider || item.source }}
                </span>
                <span v-if="item.duration" class="absolute bottom-1.5 right-1.5 rounded-chip bg-deep/85 px-1.5 py-0.5 font-mono text-[10px] text-ink">
                  {{ item.duration }}s
                </span>
                <span
                  class="absolute inset-0 flex items-center justify-center bg-deep/45 opacity-0 transition-opacity group-hover:opacity-100"
                >
                  <LoaderCircle
                    v-if="isAdding(item.id)"
                    class="h-5 w-5 animate-spin text-brand"
                  />
                  <span v-else class="flex h-7 w-7 items-center justify-center rounded-full bg-brand text-deep">
                    <Plus class="h-4 w-4" />
                  </span>
                </span>
              </div>
              <p class="truncate px-2 py-1.5 text-[11px] text-ink" :title="item.title">
                {{ item.title || 'Klip B-Roll' }}
              </p>
            </div>
          </div>
        </div>
      </div>

      <div v-else-if="activeTab === 'audio'" class="space-y-3 p-3">
        <div class="rounded-card border border-edge bg-raise/60 p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex min-w-0 items-center gap-2">
              <div class="flex h-8 w-8 shrink-0 items-center justify-center rounded-chip bg-brand/15 text-brand">
                <Music class="h-4 w-4" />
              </div>
              <div class="min-w-0">
                <p class="text-[11px] uppercase tracking-wide text-mist">A-Roll</p>
                <p class="truncate text-xs font-medium text-ink">
                  {{ arollMedia?.file_name || 'Belum ada audio' }}
                </p>
              </div>
            </div>
            <button
              v-if="!arollMedia"
              type="button"
              class="flex h-7 shrink-0 items-center gap-1 rounded-chip border border-edge bg-panel px-2 text-[10px] text-ink hover:bg-edge"
              @click="emit('upload-aroll')"
            >
              <Upload class="h-3 w-3" />
              Unggah
            </button>
            <span v-else class="shrink-0 font-mono text-[11px] text-mist">
              {{ arollMedia.duration }}s
            </span>
          </div>
          <div v-if="arollMedia" class="mt-2 h-8">
            <WaveformBars :seed="arollMedia.file_name" active />
          </div>
        </div>

        <div class="flex items-center justify-between">
          <span class="text-[11px] font-semibold uppercase tracking-[0.12em] text-mist">
            Audio internal
          </span>
          <span class="text-[10px] text-mist">{{ audioAssets.length }}</span>
        </div>

        <div v-if="isLoadingInternal" class="flex items-center gap-2 py-6 text-xs text-mist">
          <LoaderCircle class="h-4 w-4 animate-spin text-brand" />
          Memuat audio...
        </div>

        <div v-else-if="audioAssets.length === 0" class="rounded-card border border-dashed border-edge p-6 text-center">
          <Music class="mx-auto mb-2 h-6 w-6 text-mist" />
          <p class="text-sm font-medium text-ink">Belum ada audio internal</p>
          <p class="mt-1 text-[11px] leading-relaxed text-mist">
            Audio yang diunggah admin akan muncul di sini.
          </p>
        </div>

        <div v-else class="space-y-2">
          <div
            v-for="asset in audioAssets"
            :key="asset.asset_id"
            draggable="true"
            class="group flex cursor-grab items-center gap-2 rounded-card border border-edge bg-raise p-2 transition-colors hover:border-mist/60 active:cursor-grabbing"
            @dragstart="onDragStart($event, internalPayload(asset))"
          >
            <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-chip bg-deep text-mist">
              <Music class="h-4 w-4" />
            </div>
            <div class="min-w-0 flex-1">
              <p class="truncate text-xs font-medium text-ink">{{ asset.title }}</p>
              <p class="font-mono text-[10px] text-mist">
                {{ asset.file_type || 'Audio' }}<span v-if="asset.duration"> · {{ asset.duration }}s</span>
              </p>
            </div>
            <button
              type="button"
              class="flex h-7 w-7 shrink-0 items-center justify-center rounded-chip bg-panel text-mist transition-colors hover:bg-brand hover:text-deep"
              title="Tambahkan ke timeline"
              aria-label="Tambahkan ke timeline"
              :disabled="isAdding(asset.asset_id)"
              @click="addAudioAsset(asset)"
            >
              <LoaderCircle v-if="isAdding(asset.asset_id)" class="h-3.5 w-3.5 animate-spin" />
              <Plus v-else class="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      <div v-else class="space-y-3 p-3">
        <button
          type="button"
          class="flex h-9 w-full items-center justify-center gap-1.5 rounded-chip border border-teal-tape/50 bg-teal-tape/20 text-xs font-semibold text-ink transition-colors hover:bg-teal-tape/30"
          @click="emit('add-text')"
        >
          <Plus class="h-3.5 w-3.5" />
          Tambah teks
        </button>

        <div class="rounded-card border border-edge bg-raise/60 p-3">
          <div class="mb-2 flex items-center gap-1.5">
            <WandSparkles class="h-3.5 w-3.5 text-brand" />
            <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">
              Auto caption
            </span>
          </div>

          <label class="mb-2 block">
            <span class="mb-1 block text-[10px] text-mist">Bahasa transkripsi</span>
            <select
              :value="captionLanguage"
              class="h-8 w-full rounded-chip border border-edge bg-panel px-2 text-xs text-ink outline-none focus:border-brand"
              @change="emit('update:captionLanguage', $event.target.value)"
            >
              <option value="id">Indonesia</option>
              <option value="en">Inggris</option>
            </select>
          </label>

          <label class="mb-2 block">
            <span class="mb-1 block text-[10px] text-mist">Gaya caption</span>
            <select
              :value="captionPreset"
              class="h-8 w-full rounded-chip border border-edge bg-panel px-2 text-xs text-ink outline-none focus:border-brand"
              @change="emit('update:captionPreset', $event.target.value)"
            >
              <option v-for="preset in TEXT_PRESETS" :key="preset.key" :value="preset.key">
                {{ preset.label }}
              </option>
            </select>
          </label>

          <button
            type="button"
            class="flex h-8 w-full items-center justify-center gap-1.5 rounded-chip bg-brand text-xs font-semibold text-deep transition-colors hover:brightness-110 disabled:opacity-50"
            :disabled="isAutoCaptioning"
            @click="emit('auto-caption')"
          >
            <LoaderCircle v-if="isAutoCaptioning" class="h-3.5 w-3.5 animate-spin" />
            <WandSparkles v-else class="h-3.5 w-3.5" />
            {{ isAutoCaptioning ? 'Mengambil transkripsi...' : 'Auto caption' }}
          </button>

          <p
            v-if="captionMessage"
            class="mt-2 rounded-chip bg-raise px-2 py-1.5 text-[10px] leading-relaxed text-mist"
          >
            {{ captionMessage }}
          </p>
          <p
            v-if="captionError"
            class="mt-2 rounded-chip bg-signal/10 px-2 py-1.5 text-[10px] leading-relaxed text-signal"
          >
            {{ captionError }}
          </p>
        </div>

        <div v-if="captionDrafts.length" class="rounded-card border border-edge bg-raise/60 p-3">
          <div class="mb-2 flex items-center justify-between">
            <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">
              Pratinjau caption
            </span>
            <span class="font-mono text-[10px] text-mist">{{ captionDrafts.length }} baris</span>
          </div>
          <div class="max-h-64 space-y-2 overflow-y-auto ws-scroll pr-1">
            <div
              v-for="(draft, index) in captionDrafts"
              :key="`${draft.start}-${index}`"
              class="rounded-chip border border-edge bg-panel p-2"
            >
              <span class="mb-1 block font-mono text-[9px] text-mist">
                {{ Number(draft.start).toFixed(1) }}–{{ Number(draft.end).toFixed(1) }}s
              </span>
              <textarea
                :value="draft.text"
                rows="2"
                class="w-full resize-none rounded-chip border border-edge bg-deep px-2 py-1 text-[11px] text-ink outline-none focus:border-brand"
                @input="emit('update:captionDraft', { index, text: $event.target.value })"
              ></textarea>
            </div>
          </div>
          <button
            type="button"
            class="mt-2 flex h-8 w-full items-center justify-center gap-1.5 rounded-chip border border-brand/40 bg-brand/15 text-xs font-medium text-brand transition-colors hover:bg-brand/25"
            @click="emit('apply-captions')"
          >
            <Type class="h-3.5 w-3.5" />
            Terapkan ke timeline
          </button>
        </div>

        <div class="flex items-center justify-between">
          <span class="text-[11px] font-semibold uppercase tracking-[0.12em] text-mist">
            Klip teks
          </span>
          <span class="text-[10px] text-mist">{{ textClips.length }}</span>
        </div>

        <div v-if="textClips.length === 0" class="rounded-card border border-dashed border-edge p-6 text-center">
          <Type class="mx-auto mb-2 h-6 w-6 text-mist" />
          <p class="text-sm font-medium text-ink">Belum ada teks</p>
          <p class="mt-1 text-[11px] leading-relaxed text-mist">
            Tambah teks manual atau buat caption otomatis dari transkripsi lagu.
          </p>
        </div>

        <div v-else class="space-y-2">
          <button
            v-for="clip in textClips"
            :key="clip.id"
            type="button"
            class="flex w-full items-center gap-2 rounded-card border bg-raise p-2 text-left transition-colors"
            :class="
              selectedTextClip?.id === clip.id
                ? 'border-brand'
                : 'border-edge hover:border-mist/60'
            "
            @click="emit('select-text', clip)"
          >
            <div class="flex h-8 w-8 shrink-0 items-center justify-center rounded-chip bg-teal-tape/20 text-teal-tape">
              <Type class="h-4 w-4" />
            </div>
            <div class="min-w-0 flex-1">
              <p class="truncate text-xs font-medium text-ink">{{ clip.text || 'Teks' }}</p>
              <p class="font-mono text-[10px] text-mist">
                {{ clip.start.toFixed(1) }}–{{ clip.end.toFixed(1) }}s
              </p>
            </div>
          </button>
        </div>
      </div>
    </div>

    <div class="flex h-9 shrink-0 items-center justify-between border-t border-edge px-3 text-[10px] text-mist">
      <span class="flex items-center gap-1.5">
        <FolderArchive class="h-3 w-3" />
        {{ internalAssets.length }} aset
      </span>
      <span class="font-mono">{{ aiClips.length }} AI</span>
    </div>
  </aside>
</template>
