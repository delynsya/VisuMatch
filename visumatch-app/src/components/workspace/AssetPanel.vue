<script setup>
import { computed, ref } from 'vue'
import {
  Blend,
  Captions,
  Film,
  FolderArchive,
  LoaderCircle,
  Music,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Type,
  Upload,
  WandSparkles,
} from 'lucide-vue-next'
import WaveformBars from './WaveformBars.vue'
import TransitionPresetCard from './TransitionPresetCard.vue'
import {
  formatBytes,
  isAudioFileName,
  resolveClipPreviewUrl,
  resolveUserClipThumbnailUrl,
} from '../../utils/media'
import { TRANSITION_PRESETS } from '../../utils/transitions'
import {
  isAttributionRequired,
  licenseLabel,
  safeMediaUrl,
  sourceLabel,
  stripExternalText,
  visibleWarnings as toVisibleWarnings,
} from '../../utils/externalText'
import { describeBrollClip, describeBrollMatch } from '../../utils/brollMatch'

const props = defineProps({
  activeTab: { type: String, default: 'ai' },
  searchQuery: { type: String, default: '' },
  searchSource: { type: String, default: 'all' },
  isSearching: { type: Boolean, default: false },
  searchResults: { type: Array, default: () => [] },
  searchWarnings: { type: Array, default: () => [] },
  searchMessage: { type: String, default: '' },
  searchSuggestions: { type: Array, default: () => [] },
  aiClips: { type: Array, default: () => [] },
  internalAssets: { type: Array, default: () => [] },
  isLoadingInternal: { type: Boolean, default: false },
  userClips: { type: Array, default: () => [] },
  isLoadingUserClips: { type: Boolean, default: false },
  isUploadingUserClip: { type: Boolean, default: false },
  userClipQuota: { type: Object, default: null },
  userId: { type: [Number, String, null], default: null },
  addingClipId: { type: [String, Number, null], default: null },
  arollMedia: { type: Object, default: null },
  selectedClip: { type: Object, default: null },
  isGeneratingBroll: { type: Boolean, default: false },
  hasAudioClips: { type: Boolean, default: false },
  textClips: { type: Array, default: () => [] },
  selectedTextClip: { type: Object, default: null },
})

const emit = defineEmits([
  'update:activeTab',
  'update:searchQuery',
  'update:searchSource',
  'search',
  'search-suggestion',
  'add-item',
  'add-internal',
  'refresh-internal',
  'upload-user-clip',
  'rename-user-clip',
  'delete-user-clip',
  'open-ai',
  'select-clip',
  'upload-aroll',
  'add-text',
  'select-text',
  'apply-transition',
  'open-auto-subtitle',
])

const searchInput = ref(null)

const tabs = [
  { key: 'ai', label: 'AI', icon: Sparkles },
  { key: 'search', label: 'Cari', icon: Search },
  { key: 'clips', label: 'Klip', icon: Upload },
  { key: 'audio', label: 'Audio', icon: Music },
  { key: 'text', label: 'Teks', icon: Type },
  { key: 'transition', label: 'Transisi', icon: Blend },
]

const applyTransition = (type) => {
  emit('apply-transition', {
    edlId: props.selectedClip?.edl_id || null,
    type,
  })
}

const audioAssets = computed(() =>
  props.internalAssets.filter((asset) =>
    isAudioFileName(asset.file_name || asset.title || asset.file_type),
  ),
)

const visibleWarnings = computed(() => toVisibleWarnings(props.searchWarnings))

const sourceOptions = [
  { value: 'all', label: 'Semua' },
  { value: 'pixabay', label: 'Pixabay' },
  { value: 'wikimedia', label: 'Wikimedia' },
  { value: 'internet_archive', label: 'Internet Archive' },
  { value: 'internal', label: 'Internal' },
]

const cardTitle = (item) => stripExternalText(item.title, 120) || 'Klip B-Roll'
const cardSource = (item) => sourceLabel(item.provider || item.source)
const cardLicense = (item) => licenseLabel(item)
const cardNeedsAttribution = (item) => isAttributionRequired(item)
const cardRightsNotice = (item) => stripExternalText(item.rights_notice, 240)

// AI-tab cards show the original title (not the search keyword), use the
// thumbnail image (not the first video frame) and explain the match on hover.
const failedThumbs = ref(new Set())
const markThumbFailed = (id) => {
  const next = new Set(failedThumbs.value)
  next.add(id)
  failedThumbs.value = next
}
const aiClipTitle = (clip) =>
  stripExternalText(clip.b_roll?.title, 120) || clip.asset?.title || 'Klip AI'
const aiClipThumb = (clip) => safeMediaUrl(clip.b_roll?.thumbnail_url)
const aiClipTooltip = (clip) => {
  const broll = clip.b_roll
  if (!broll) return aiClipTitle(clip)
  const info = describeBrollClip(broll)
  const badge = info.badge ? ` [${info.badge}]` : ''
  return [
    `Keyword utama: ${info.keywordUtama || '—'}`,
    `Query yang dipakai: ${info.queryDipakai || '—'}`,
    `Tingkat kecocokan: ${info.level}${badge}`,
    `Judul asli: ${stripExternalText(broll.title, 160) || '—'}`,
    `Tags asli: ${stripExternalText(broll.tags, 200) || '—'}`,
    `Cocok karena: ${info.cocokKarena}`,
  ].join('\n')
}
const searchItemTooltip = (item) => {
  const match = describeBrollMatch(props.searchQuery, item.tags, item.title)
  const badge = match.matchLevel === 'langsung' ? '' : ` [tema terdekat]`
  return [
    `Keyword: ${props.searchQuery || '—'}`,
    `Judul asli: ${stripExternalText(item.title, 160) || '—'}`,
    `Tags asli: ${stripExternalText(Array.isArray(item.tags) ? item.tags.join(', ') : item.tags, 200) || '—'}`,
    `Cocok karena: ${match.matchedTags.length ? match.matchedTags.join(', ') : '—'}`,
    `Tingkat kecocokan: ${match.matchLevel}${badge}`,
  ].join('\n')
}

const suggestionNotice =
  'Nama orang atau karakter film biasanya tidak tersedia di stok video gratis. Coba kata umum:'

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
    external_id: String(item.external_id || item.id),
    external_file: item.external_file || undefined,
    preview_url: item.preview_url || item.thumbnail_url,
    thumbnail_url: item.thumbnail_url || undefined,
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

const clipFileInput = ref(null)
const showClipConsent = ref(false)
const clipConsentChecked = ref(false)
const pendingClipFile = ref(null)

const consentKey = computed(
  () => `visumatch_clip_upload_consent_v1_${props.userId || 'anon'}`,
)
const hasClipConsent = () => localStorage.getItem(consentKey.value) === '1'

const maxUploadMb = computed(
  () =>
    Math.round(
      (Number(props.userClipQuota?.file_limits?.max_bytes) || 200 * 1024 * 1024) /
        (1024 * 1024),
    ),
)
const maxUploadMinutes = computed(() => {
  const seconds = Number(props.userClipQuota?.file_limits?.max_duration) || 300
  return Math.round((seconds / 60) * 10) / 10
})

const quotaText = computed(() => {
  const quota = props.userClipQuota
  if (!quota) return 'Klip yang kamu unggah untuk proyek ini'
  return `${quota.used?.clips ?? 0}/${quota.limits?.maxClips ?? '-'} klip · ${formatBytes(
    quota.used?.bytes ?? 0,
  )} / ${formatBytes(quota.limits?.maxBytes ?? 0)}`
})

const pickClipFile = () => clipFileInput.value?.click()

const requestClipUpload = (file) => {
  if (!file || props.isUploadingUserClip) return
  if (hasClipConsent()) {
    emit('upload-user-clip', file)
    return
  }
  pendingClipFile.value = file
  clipConsentChecked.value = false
  showClipConsent.value = true
}

const onClipFileChange = (event) => {
  const file = event.target.files?.[0]
  if (file) requestClipUpload(file)
  event.target.value = ''
}

const onClipDrop = (event) => {
  const file = event.dataTransfer?.files?.[0]
  if (file) requestClipUpload(file)
}

const confirmClipConsent = () => {
  if (!clipConsentChecked.value || !pendingClipFile.value) return
  localStorage.setItem(consentKey.value, '1')
  const file = pendingClipFile.value
  pendingClipFile.value = null
  showClipConsent.value = false
  emit('upload-user-clip', file)
}

const cancelClipConsent = () => {
  pendingClipFile.value = null
  clipConsentChecked.value = false
  showClipConsent.value = false
}

const clipPayload = (clip) => ({
  kind: 'user_clip',
  user_clip_id: clip.clip_id,
  title: clip.display_name,
})

const addClip = (clip) => emit('add-item', clipPayload(clip))

const clipThumbnail = (clip) => resolveUserClipThumbnailUrl(clip.clip_id)

const clipDuration = (clip) => `${Number(clip.duration || 0).toFixed(1)}s`

const renameClip = (clip) => {
  const name = window.prompt('Nama klip', clip.display_name)
  if (name === null) return
  const trimmed = name.trim()
  if (!trimmed || trimmed === clip.display_name) return
  emit('rename-user-clip', { clipId: clip.clip_id, display_name: trimmed })
}

const deleteClip = (clip) => emit('delete-user-clip', clip)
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

    <div class="mx-2 grid shrink-0 grid-cols-6 gap-1 rounded-card bg-deep/60 p-1">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        type="button"
        class="flex h-8 items-center justify-center gap-1 rounded-chip text-[10px] font-medium transition-colors"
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
            <p class="text-[11px] text-mist">{{ aiClips.length }} klip di track V1</p>
          </div>
          <button
            type="button"
            class="flex h-8 items-center gap-1.5 rounded-chip border border-brand/40 bg-brand/15 px-2.5 text-[11px] font-medium text-brand transition-colors hover:bg-brand/25 disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="!hasAudioClips"
            :title="hasAudioClips ? 'Generate B-Roll dari audio hasil suntingan' : 'Tambahkan klip audio dulu'"
            @click="emit('open-ai')"
          >
            <WandSparkles class="h-3.5 w-3.5" />
            <span>Generate</span>
          </button>
        </div>

        <div v-if="isGeneratingBroll" class="flex items-center gap-2 rounded-card border border-edge bg-raise/60 p-3">
          <LoaderCircle class="h-4 w-4 animate-spin text-brand" />
          <span class="text-xs text-mist">Menyusun B-Roll AI...</span>
        </div>

        <div v-else-if="aiClips.length === 0" class="rounded-card border border-dashed border-edge p-5 text-center">
          <Sparkles class="mx-auto mb-2 h-6 w-6 text-mist" />
          <p class="text-sm font-medium text-ink">Belum ada B-Roll AI</p>
          <p class="mt-1 text-[11px] leading-relaxed text-mist">
            Sunting lagu dulu (trim, split, geser), lalu buat B-Roll dari bagian audio yang masih dipakai.
          </p>
          <button
            type="button"
            class="mt-3 flex h-9 w-full items-center justify-center gap-1.5 rounded-chip bg-brand px-3 text-xs font-semibold text-deep transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="!hasAudioClips"
            @click="emit('open-ai')"
          >
            <WandSparkles class="h-3.5 w-3.5" />
            Generate B-Roll
          </button>
          <p v-if="!hasAudioClips" class="mt-2 text-[10px] leading-relaxed text-mist">
            Tambahkan klip audio ke timeline terlebih dahulu.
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
            :title="aiClipTooltip(clip)"
            @dragstart="onDragStart($event, aiClipPayload(clip))"
            @click="emit('select-clip', clip)"
          >
            <div class="relative aspect-video overflow-hidden bg-deep">
              <img
                v-if="aiClipThumb(clip) && !failedThumbs.has(clip.edl_id)"
                :src="aiClipThumb(clip)"
                :alt="aiClipTitle(clip)"
                class="h-full w-full object-cover opacity-90"
                loading="lazy"
                @error="markThumbFailed(clip.edl_id)"
              />
              <div v-else class="flex h-full w-full flex-col items-center justify-center gap-1 bg-raise/60">
                <Film class="h-5 w-5 text-mist" />
                <span class="text-[8px] uppercase tracking-wide text-mist/70">Tanpa pratinjau</span>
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
            <p class="truncate px-2 py-1.5 text-[11px] text-ink" :title="aiClipTitle(clip)">
              {{ aiClipTitle(clip) }}
            </p>
            <p
              v-if="clip.b_roll?.search_query"
              class="truncate px-2 pb-1.5 text-[9px] text-mist/80"
              :title="`Keyword: ${clip.b_roll.search_query}`"
            >
              Keyword: {{ clip.b_roll.search_query }}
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

          <div class="flex flex-wrap items-center gap-1">
            <button
              v-for="option in sourceOptions"
              :key="option.value"
              type="button"
              class="rounded-chip px-2 py-1 text-[10px] font-medium transition-colors"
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

          <div v-if="visibleWarnings.length" class="space-y-1 rounded-chip bg-raise/70 p-2 text-[10px] leading-relaxed text-ochre">
            <p v-for="warning in visibleWarnings" :key="warning">{{ warning }}</p>
          </div>

          <div
            v-if="searchMessage || searchSuggestions.length"
            class="rounded-chip border border-ochre/40 bg-ochre/10 p-2 text-[10px] leading-relaxed text-ochre"
          >
            <p v-if="searchMessage">{{ searchMessage }}</p>
            <template v-if="searchSuggestions.length">
              <p :class="{ 'mt-1': searchMessage }">{{ suggestionNotice }}</p>
              <div class="mt-1.5 flex flex-wrap gap-1">
                <button
                  v-for="suggestion in searchSuggestions"
                  :key="suggestion"
                  type="button"
                  class="rounded-chip border border-ochre/40 bg-panel px-1.5 py-0.5 text-[10px] text-ink transition-colors hover:border-brand hover:text-brand"
                  @click="emit('search-suggestion', suggestion)"
                >
                  {{ suggestion }}
                </button>
              </div>
            </template>
          </div>
        </div>

        <div class="flex-1 p-3">
          <div v-if="isSearching" class="flex flex-col items-center gap-2 py-12 text-mist">
            <LoaderCircle class="h-5 w-5 animate-spin text-brand" />
            <span class="text-xs">Mencari klip B-Roll...</span>
          </div>

          <div v-else-if="searchResults.length === 0" class="py-12 text-center">
            <Search class="mx-auto mb-2 h-6 w-6 text-mist" />
            <p class="text-sm font-medium text-ink">
              {{ searchMessage ? 'Tidak ada hasil yang cocok' : 'Belum ada hasil' }}
            </p>
            <p class="mt-1 text-[11px] leading-relaxed text-mist">
              {{
                searchMessage
                  ? 'Coba kata kunci lain atau pilih saran di atas.'
                  : 'Telusuri Pixabay, Wikimedia Commons, Internet Archive, atau aset studio internal.'
              }}
            </p>
          </div>

          <div v-else class="grid grid-cols-2 gap-2">
            <div
              v-for="item in searchResults"
              :key="`${item.source}-${item.id}`"
              draggable="true"
              :title="searchItemTooltip(item)"
              class="group cursor-grab overflow-hidden rounded-card border border-edge bg-raise transition-colors hover:border-mist/60 active:cursor-grabbing"
              @dragstart="onDragStart($event, searchItemPayload(item))"
              @click="addSearchItem(item)"
            >
              <div class="relative aspect-video overflow-hidden bg-deep">
                <img
                  v-if="safeMediaUrl(item.thumbnail_url)"
                  :src="safeMediaUrl(item.thumbnail_url)"
                  :alt="cardTitle(item)"
                  class="h-full w-full object-cover"
                  loading="lazy"
                />
                <div v-else class="flex h-full w-full items-center justify-center">
                  <Film class="h-5 w-5 text-mist" />
                </div>
                <span class="absolute left-1.5 top-1.5 rounded-chip bg-deep/85 px-1.5 py-0.5 text-[9px] uppercase text-mist">
                  {{ cardSource(item) }}
                </span>
                <span
                  v-if="cardLicense(item)"
                  class="absolute right-1.5 top-1.5 rounded-chip border border-brand/40 bg-deep/85 px-1.5 py-0.5 text-[9px] font-medium text-brand"
                >
                  {{ cardLicense(item) }}
                </span>
                <span
                  v-if="cardNeedsAttribution(item)"
                  class="absolute bottom-1.5 left-1.5 rounded-chip border border-ochre/50 bg-deep/85 px-1.5 py-0.5 text-[9px] font-medium text-ochre"
                >
                  Perlu atribusi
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
              <p class="truncate px-2 py-1.5 text-[11px] text-ink" :title="cardTitle(item)">
                {{ cardTitle(item) }}
              </p>
              <p
                v-if="cardRightsNotice(item)"
                class="px-2 pb-1.5 text-[9px] leading-snug text-ochre/90"
              >
                {{ cardRightsNotice(item) }}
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
                {{ asset.file_type || 'Audio' }}<span v-if="asset.duration"> Â· {{ asset.duration }}s</span>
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

      <div v-else-if="activeTab === 'transition'" class="space-y-3 p-3">
        <div class="rounded-card border border-edge bg-raise/60 p-3">
          <div class="mb-1 flex items-center gap-1.5">
            <Blend class="h-3.5 w-3.5 text-brand" />
            <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">
              Transisi
            </span>
          </div>
          <p class="text-[10px] leading-relaxed text-mist">
            Seret preset ke batas dua klip yang bersebelahan, atau pilih klip lalu klik preset
            untuk menerapkannya di awal klip.
          </p>
          <p class="mt-1 text-[10px] leading-relaxed text-mist/80">
            Durasi transisi diatur dari panel properti klip.
          </p>
        </div>

        <div class="grid grid-cols-2 gap-2">
          <TransitionPresetCard
            v-for="preset in TRANSITION_PRESETS"
            :key="preset.key"
            :preset="preset"
            @apply="applyTransition"
          />
        </div>

        <p
          v-if="!selectedClip"
          class="rounded-chip border border-edge bg-panel px-2 py-1.5 text-[10px] leading-relaxed text-mist"
        >
          Pilih klip video terlebih dahulu untuk menerapkan transisi lewat klik.
        </p>
      </div>

      <div v-else-if="activeTab === 'clips'" class="space-y-3 p-3">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <p class="text-sm font-medium text-ink">Klip saya</p>
            <p class="truncate text-[10px] text-mist">{{ quotaText }}</p>
          </div>
          <button
            type="button"
            class="flex h-8 shrink-0 items-center gap-1.5 rounded-chip border border-brand/40 bg-brand/15 px-2.5 text-[11px] font-medium text-brand transition-colors hover:bg-brand/25 disabled:opacity-50"
            :disabled="isUploadingUserClip"
            @click="pickClipFile"
          >
            <LoaderCircle v-if="isUploadingUserClip" class="h-3.5 w-3.5 animate-spin" />
            <Upload v-else class="h-3.5 w-3.5" />
            <span>Unggah klip</span>
          </button>
        </div>

        <input
          ref="clipFileInput"
          type="file"
          accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
          class="hidden"
          @change="onClipFileChange"
        />

        <div
          role="button"
          tabindex="0"
          class="flex min-h-[84px] w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-card border border-dashed border-edge bg-raise/40 p-3 text-center transition-colors hover:border-brand"
          @click="pickClipFile"
          @keyup.enter="pickClipFile"
          @dragover.prevent
          @drop.prevent="onClipDrop"
        >
          <Upload class="h-5 w-5 text-mist" />
          <p class="text-xs font-medium text-ink">Tarik &amp; lepas video di sini</p>
          <p class="text-[10px] text-mist">
            MP4, WebM, MOV · maks {{ maxUploadMb }} MB / {{ maxUploadMinutes }} menit
          </p>
        </div>

        <div
          v-if="showClipConsent"
          class="rounded-card border border-ochre/50 bg-ochre/10 p-3 text-[11px] leading-relaxed text-ink"
        >
          <p>
            Gunakan hanya video yang kamu miliki atau yang kamu punya izin pakainya. Kamu
            bertanggung jawab atas hak cipta klip yang diunggah.
          </p>
          <label class="mt-2 flex items-start gap-2">
            <input v-model="clipConsentChecked" type="checkbox" class="mt-0.5" />
            <span>Saya memahami dan menyetujui pernyataan ini.</span>
          </label>
          <div class="mt-2 flex justify-end gap-2">
            <button
              type="button"
              class="h-7 rounded-chip border border-edge bg-panel px-2 text-[10px] text-mist hover:bg-edge"
              @click="cancelClipConsent"
            >
              Batal
            </button>
            <button
              type="button"
              class="h-7 rounded-chip bg-brand px-2.5 text-[10px] font-semibold text-deep disabled:opacity-50"
              :disabled="!clipConsentChecked"
              @click="confirmClipConsent"
            >
              Setuju &amp; unggah
            </button>
          </div>
        </div>

        <div v-if="isLoadingUserClips" class="flex items-center gap-2 py-6 text-xs text-mist">
          <LoaderCircle class="h-4 w-4 animate-spin text-brand" />
          Memuat klip...
        </div>

        <div
          v-else-if="userClips.length === 0"
          class="rounded-card border border-dashed border-edge p-6 text-center"
        >
          <Film class="mx-auto mb-2 h-6 w-6 text-mist" />
          <p class="text-sm font-medium text-ink">Belum ada klip</p>
          <p class="mt-1 text-[11px] leading-relaxed text-mist">
            Unggah video milikmu untuk dipakai sebagai B-Roll di timeline.
          </p>
        </div>

        <div v-else class="grid grid-cols-2 gap-2">
          <div
            v-for="clip in userClips"
            :key="clip.clip_id"
            draggable="true"
            class="group cursor-grab overflow-hidden rounded-card border border-edge bg-raise transition-colors hover:border-mist/60 active:cursor-grabbing"
            @dragstart="onDragStart($event, clipPayload(clip))"
            @click="addClip(clip)"
          >
            <div class="relative aspect-video overflow-hidden bg-deep">
              <img
                v-if="clipThumbnail(clip)"
                :src="clipThumbnail(clip)"
                :alt="clip.display_name"
                class="h-full w-full object-cover"
                loading="lazy"
              />
              <div v-else class="flex h-full w-full items-center justify-center">
                <Film class="h-5 w-5 text-mist" />
              </div>
              <span class="absolute left-1.5 top-1.5 rounded-chip bg-deep/85 px-1.5 py-0.5 text-[9px] uppercase text-mist">
                Klip saya
              </span>
              <span class="absolute bottom-1.5 right-1.5 rounded-chip bg-deep/85 px-1.5 py-0.5 font-mono text-[10px] text-ink">
                {{ clipDuration(clip) }}
              </span>
              <span class="absolute inset-0 flex items-center justify-center bg-deep/45 opacity-0 transition-opacity group-hover:opacity-100">
                <span class="flex h-7 w-7 items-center justify-center rounded-full bg-brand text-deep">
                  <Plus class="h-4 w-4" />
                </span>
              </span>
            </div>
            <div class="flex items-center gap-1 px-2 py-1.5">
              <p class="min-w-0 flex-1 truncate text-[11px] text-ink" :title="clip.display_name">
                {{ clip.display_name }}
              </p>
              <button
                type="button"
                class="flex h-5 w-5 shrink-0 items-center justify-center rounded text-mist transition-colors hover:bg-panel hover:text-ink"
                title="Ganti nama klip"
                aria-label="Ganti nama klip"
                @click.stop="renameClip(clip)"
              >
                <Pencil class="h-3 w-3" />
              </button>
              <button
                type="button"
                class="flex h-5 w-5 shrink-0 items-center justify-center rounded text-mist transition-colors hover:bg-signal/20 hover:text-signal"
                title="Hapus klip"
                aria-label="Hapus klip"
                @click.stop="deleteClip(clip)"
              >
                <Trash2 class="h-3 w-3" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <div v-else class="space-y-3 p-3">
        <button
          type="button"
          class="flex h-9 w-full items-center justify-center gap-1.5 rounded-chip border border-brand/40 bg-brand/15 text-xs font-semibold text-brand transition-colors hover:bg-brand/25"
          @click="emit('open-auto-subtitle')"
        >
          <Captions class="h-3.5 w-3.5" />
          Auto subtitle
        </button>
        <button
          type="button"
          class="flex h-9 w-full items-center justify-center gap-1.5 rounded-chip border border-teal-tape/50 bg-teal-tape/20 text-xs font-semibold text-ink transition-colors hover:bg-teal-tape/30"
          @click="emit('add-text')"
        >
          <Plus class="h-3.5 w-3.5" />
          Tambah teks
        </button>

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
            Tambah teks overlay manual, lalu atur gaya dan posisinya di panel properti.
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
                {{ clip.start.toFixed(1) }}â€“{{ clip.end.toFixed(1) }}s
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
