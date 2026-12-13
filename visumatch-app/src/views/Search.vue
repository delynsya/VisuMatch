<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowLeft,
  Film,
  LoaderCircle,
  Plus,
  Search as SearchIcon,
  X,
} from 'lucide-vue-next'
import { api } from '../api'
import { showToast } from '../toast'
import {
  isAttributionRequired,
  licenseLabel,
  safeMediaUrl,
  sourceLabel,
  stripExternalText,
  visibleWarnings,
} from '../utils/externalText'
import { describeBrollMatch, detectGameTopicName } from '../utils/brollMatch'

const route = useRoute()
const router = useRouter()

const SEARCH_SOURCES = [
  { value: 'all', label: 'Semua' },
  { value: 'pixabay', label: 'Pixabay' },
  { value: 'pexels', label: 'Pexels' },
  { value: 'wikimedia', label: 'Wikimedia' },
  { value: 'internet_archive', label: 'Internet Archive' },
  { value: 'internal', label: 'Internal' },
]
const SOURCE_VALUES = SEARCH_SOURCES.map((s) => s.value)
const PER_PAGE = 24

const qInput = ref('')
const source = ref('all')
const projectId = ref(null)

const results = ref([])
const page = ref(1)
const hasMore = ref(false)
const total = ref(null)
const limits = ref([])
const warnings = ref([])
const message = ref('')
const sources = ref([])
const isLoading = ref(false)
const isLoadingMore = ref(false)
const errorText = ref('')

const hoveredId = ref(null)
const failedThumbs = ref(new Set())
const sentinel = ref(null)

let debounceTimer = null
let observer = null
let abortController = null
let requestId = 0
let lastSignature = ''

// Project picker (when the results page was opened without a project)
const showProjectPicker = ref(false)
const projects = ref([])
const selectedProject = ref('')
const pendingItem = ref(null)
const isAdding = ref(false)
const addingId = ref(null)

const queryString = computed(() => String(route.query.q || '').trim())
const gameTopic = computed(() => detectGameTopicName(queryString.value))
const displayWarnings = computed(() => visibleWarnings(warnings.value))

const signature = () =>
  `${queryString.value}|${source.value}|${projectId.value || ''}`

const dedupeKey = (item) => `${item.source || ''}-${item.provider || ''}-${item.id}`

const mergeResults = (incoming) => {
  const seen = new Set(results.value.map(dedupeKey))
  const merged = [...results.value]
  for (const item of incoming) {
    const key = dedupeKey(item)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(item)
  }
  results.value = merged
}

const runSearch = async (reset) => {
  const q = queryString.value
  if (!q || q.length < 2) {
    results.value = []
    hasMore.value = false
    total.value = null
    message.value = ''
    return
  }

  if (reset) {
    page.value = 1
    results.value = []
    hasMore.value = false
    total.value = null
    limits.value = []
    warnings.value = []
    message.value = ''
    sources.value = []
    errorText.value = ''
  }

  abortController?.abort()
  abortController = new AbortController()
  const id = ++requestId
  if (reset) isLoading.value = true
  else isLoadingMore.value = true

  try {
    const res = await api.searchBroll({
      q,
      source: source.value,
      page: page.value,
      per_page: PER_PAGE,
      signal: abortController.signal,
      silent: true,
    })
    if (id !== requestId) return
    mergeResults(res.results || [])
    hasMore.value = Boolean(res.hasMore)
    total.value = res.total ?? null
    limits.value = res.limits || []
    warnings.value = res.warnings || []
    message.value = res.message || ''
    sources.value = res.sources || []
  } catch (err) {
    if (err?.name === 'AbortError') return
    if (id !== requestId) return
    errorText.value = err?.message || 'Pencarian gagal.'
    if (reset) results.value = []
  } finally {
    if (id === requestId) {
      isLoading.value = false
      isLoadingMore.value = false
    }
  }
}

const syncFromRoute = () => {
  const nextSource = String(route.query.source || 'all')
  source.value = SOURCE_VALUES.includes(nextSource) ? nextSource : 'all'
  const proj = String(route.query.project || '').trim()
  projectId.value = proj || null
  qInput.value = queryString.value

  const sig = signature()
  if (sig !== lastSignature) {
    lastSignature = sig
    runSearch(true)
  }
}

const commitQuery = (patch = {}) => {
  const next = {
    q: queryString.value,
    source: source.value,
    ...(projectId.value ? { project: projectId.value } : {}),
    ...patch,
  }
  if (next.q && next.q.length < 2) delete next.q
  router.replace({ name: 'search', query: next })
}

const onInput = () => {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    const trimmed = qInput.value.trim()
    if (trimmed === queryString.value) return
    commitQuery({ q: trimmed })
  }, 400)
}

const onSourceChange = (value) => {
  if (value === source.value) return
  commitQuery({ source: value })
}

const loadMore = () => {
  if (!hasMore.value || isLoading.value || isLoadingMore.value) return
  page.value += 1
  runSearch(false)
}

const onSentinel = (entries) => {
  if (entries.some((entry) => entry.isIntersecting)) loadMore()
}

const backTarget = computed(() =>
  projectId.value ? `/workspace/${projectId.value}` : '/dashboard',
)
const backLabel = computed(() =>
  projectId.value ? 'Kembali ke workspace' : 'Kembali ke dashboard',
)

const markThumbFailed = (id) => {
  const next = new Set(failedThumbs.value)
  next.add(id)
  failedThumbs.value = next
}

const cardTitle = (item) => stripExternalText(item.title, 140) || 'Klip B-Roll'
const cardThumb = (item) => safeMediaUrl(item.thumbnail_url)
const cardPreview = (item) => safeMediaUrl(item.preview_url)
const cardLicense = (item) => licenseLabel(item)
const cardNeedsAttribution = (item) => isAttributionRequired(item)

const cardTooltip = (item) => {
  const tags = Array.isArray(item.tags) ? item.tags : []
  const match = describeBrollMatch(queryString.value, tags, item.title)
  return [
    `Keyword: ${queryString.value || '—'}`,
    `Judul asli: ${stripExternalText(item.title, 160) || '—'}`,
    `Tags asli: ${stripExternalText(tags.join(', '), 200) || '—'}`,
    `Cocok karena: ${match.matchedTags.length ? match.matchedTags.join(', ') : '—'}`,
    `Jenis kecocokan: ${match.matchType}`,
  ].join('\n')
}

const buildPayload = (item, startPos) => {
  const payload = {
    source: item.source || (item.asset_id ? 'internal' : 'external'),
    start_pos: startPos,
    track_layer: 'V1',
  }
  if (payload.source === 'external') {
    payload.provider = item.provider || 'pexels'
    payload.preview_url = item.preview_url || item.thumbnail_url
    payload.q = queryString.value || item.title
    payload.external_id = String(item.external_id || item.id)
    if (item.external_file) payload.external_file = item.external_file
    if (item.thumbnail_url) payload.thumbnail_url = item.thumbnail_url
    if (item.title) payload.title = item.title
  } else {
    payload.asset_id = item.asset_id || item.id
  }
  return payload
}

const addToProject = async (project, item) => {
  if (!project || !item) return
  isAdding.value = true
  addingId.value = dedupeKey(item)
  try {
    // Append after the last existing clip so the new clip never overlaps.
    let startPos = 0
    try {
      const timeline = await api.getTimeline(project)
      startPos = (timeline.timeline || []).reduce(
        (acc, clip) => Math.max(acc, Number(clip.end_pos) || 0),
        0,
      )
    } catch {
      // If the timeline cannot be read, fall back to position 0.
    }
    await api.addTimelineFromSearch(project, buildPayload(item, startPos))
    showToast('Klip ditambahkan ke timeline', 'success')
    showProjectPicker.value = false
    pendingItem.value = null
  } catch (err) {
    showToast(err?.message || 'Gagal menambahkan klip', 'error')
  } finally {
    isAdding.value = false
    addingId.value = null
  }
}

const handleAdd = async (item) => {
  if (projectId.value) {
    await addToProject(projectId.value, item)
    return
  }
  pendingItem.value = item
  showProjectPicker.value = true
  if (projects.value.length === 0) {
    try {
      const res = await api.getProjects()
      projects.value = res.projects || []
      if (projects.value[0]) selectedProject.value = String(projects.value[0].project_id)
    } catch {
      // handled by api
    }
  } else if (!selectedProject.value && projects.value[0]) {
    selectedProject.value = String(projects.value[0].project_id)
  }
}

const confirmProjectPick = async () => {
  if (!selectedProject.value || !pendingItem.value) return
  await addToProject(selectedProject.value, pendingItem.value)
}

const isAddingItem = (item) => addingId.value === dedupeKey(item)

watch(
  () => [route.query.q, route.query.source, route.query.project],
  () => syncFromRoute(),
)

onMounted(() => {
  syncFromRoute()
  observer = new IntersectionObserver(onSentinel, { rootMargin: '300px' })
  nextTick(() => {
    if (sentinel.value) observer.observe(sentinel.value)
  })
})

onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer)
  observer?.disconnect()
  abortController?.abort()
})
</script>

<template>
  <div class="min-h-[calc(100vh-72px)] w-full bg-well text-ink font-sans">
    <div class="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6">
      <div class="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-edge pb-4">
        <button
          type="button"
          class="flex h-9 items-center gap-1.5 rounded-sm border border-edge bg-well px-3 text-sm text-mist transition-colors hover:text-ink"
          @click="router.push(backTarget)"
        >
          <ArrowLeft class="h-4 w-4" />
          {{ backLabel }}
        </button>
        <div class="flex items-center gap-2">
          <button
            v-if="projectId"
            type="button"
            class="h-9 rounded-sm border border-edge bg-well px-3 text-sm text-mist transition-colors hover:text-ink"
            @click="router.push('/dashboard')"
          >
            Dashboard
          </button>
          <span v-else class="text-xs text-mist">Masuk sebagai Creator</span>
        </div>
      </div>

      <div class="mb-4 space-y-3">
        <div class="flex flex-col gap-2 sm:flex-row">
          <div class="relative flex-1">
            <SearchIcon class="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-mist" />
            <input
              v-model="qInput"
              type="text"
              placeholder="Cari B-Roll, contoh: pantai sore"
              class="h-12 w-full rounded-sm border border-edge bg-well pl-11 pr-3 text-base text-ink outline-none placeholder:text-mist/70 focus-visible:border-signal"
              @input="onInput"
              @keyup.enter="commitQuery({ q: qInput.trim() })"
            />
          </div>
        </div>

        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="option in SEARCH_SOURCES"
            :key="option.value"
            type="button"
            class="rounded-chip px-2.5 py-1 text-xs font-medium transition-colors"
            :class="
              source === option.value
                ? 'bg-brand/20 text-brand'
                : 'text-mist hover:bg-raise hover:text-ink'
            "
            @click="onSourceChange(option.value)"
          >
            {{ option.label }}
          </button>
        </div>

        <div
          v-if="gameTopic"
          class="rounded-sm border border-ochre/50 bg-ochre/10 p-3 text-xs leading-relaxed text-ochre"
        >
          Rekaman gameplay berhak cipta umumnya tidak tersedia di stok gratis; hasil berupa tema
          terdekat atau klip berlisensi terbuka dari Wikimedia/Internet Archive. Periksa lisensi
          sebelum memakai.
        </div>

        <div
          v-if="displayWarnings.length || limits.length || message"
          class="space-y-1 rounded-sm border border-edge bg-bay p-3 text-xs text-ochre"
        >
          <p v-for="w in displayWarnings" :key="w">{{ w }}</p>
          <p v-for="l in limits" :key="l">{{ l }}</p>
          <p v-if="message">{{ message }}</p>
        </div>

        <div v-if="errorText" class="rounded-sm border border-signal/60 bg-signal/10 p-3 text-sm text-ink">
          {{ errorText }}
        </div>
      </div>

      <div class="mb-3 flex items-center justify-between text-xs text-mist">
        <span class="font-mono uppercase">
          <template v-if="isLoading">Mencari...</template>
          <template v-else-if="results.length">
            {{ results.length }}<template v-if="total !== null"> dari ±{{ total }}</template> hasil
          </template>
          <template v-else>Hasil pencarian</template>
        </span>
        <span v-if="sources.length" class="font-mono">{{ sources.join(' · ') }}</span>
      </div>

      <div v-if="isLoading" class="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
        <div v-for="n in 12" :key="n" class="aspect-video animate-pulse rounded-sm border border-edge bg-bay"></div>
      </div>

      <div v-else-if="results.length === 0" class="rounded-sm border border-edge bg-bay p-10 text-center">
        <SearchIcon class="mx-auto mb-2 h-7 w-7 text-mist" />
        <p class="text-base font-medium text-ink">
          {{ message ? 'Tidak ada hasil yang cocok' : 'Mulai mencari klip' }}
        </p>
        <p class="mx-auto mt-1 max-w-md text-sm text-mist">
          {{
            message
              ? `Tidak ada klip untuk "${queryString}". Coba kata kunci lain.`
              : 'Ketik kata kunci di atas untuk menelusuri Pixabay, Wikimedia Commons, Internet Archive, dan aset internal.'
          }}
        </p>
      </div>

      <div v-else>
        <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          <div
            v-for="item in results"
            :key="dedupeKey(item)"
            :title="cardTooltip(item)"
            class="group flex flex-col overflow-hidden rounded-sm border border-edge bg-bay transition-colors hover:border-mist/60"
            @mouseenter="hoveredId = dedupeKey(item)"
            @mouseleave="hoveredId = null"
          >
            <div class="relative aspect-video overflow-hidden bg-well">
              <video
                v-if="hoveredId === dedupeKey(item) && cardPreview(item)"
                :src="cardPreview(item)"
                autoplay
                muted
                loop
                playsinline
                class="h-full w-full object-cover"
              ></video>
              <img
                v-else-if="cardThumb(item) && !failedThumbs.has(dedupeKey(item))"
                :src="cardThumb(item)"
                :alt="cardTitle(item)"
                loading="lazy"
                class="h-full w-full object-cover"
                @error="markThumbFailed(dedupeKey(item))"
              />
              <div v-else class="flex h-full w-full flex-col items-center justify-center gap-1 bg-raise/60">
                <Film class="h-5 w-5 text-mist" />
                <span class="text-[8px] uppercase tracking-wide text-mist/70">Tanpa pratinjau</span>
              </div>

              <span class="absolute left-1.5 top-1.5 rounded-chip bg-well/90 px-1.5 py-0.5 text-[9px] uppercase text-mist">
                {{ sourceLabel(item.provider || item.source) }}
              </span>
              <span
                v-if="cardLicense(item)"
                class="absolute right-1.5 top-1.5 rounded-chip border border-brand/40 bg-well/90 px-1.5 py-0.5 text-[9px] font-medium text-brand"
              >
                {{ cardLicense(item) }}
              </span>
              <span
                v-if="cardNeedsAttribution(item)"
                class="absolute bottom-1.5 left-1.5 rounded-chip border border-ochre/50 bg-well/90 px-1.5 py-0.5 text-[9px] font-medium text-ochre"
              >
                Perlu atribusi
              </span>
              <span
                v-if="item.duration"
                class="absolute bottom-1.5 right-1.5 rounded-chip bg-well/90 px-1.5 py-0.5 font-mono text-[10px] text-ink"
              >
                {{ item.duration }}s
              </span>

              <button
                type="button"
                class="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100"
                :disabled="isAddingItem(item)"
                :aria-label="`Tambahkan ${cardTitle(item)} ke timeline`"
                @click="handleAdd(item)"
              >
                <LoaderCircle v-if="isAddingItem(item)" class="h-5 w-5 animate-spin text-brand" />
                <span v-else class="flex h-8 w-8 items-center justify-center rounded-full bg-teal-tape text-ink">
                  <Plus class="h-4 w-4" />
                </span>
              </button>
            </div>
            <div class="min-w-0 p-2">
              <p class="line-clamp-1 text-xs text-ink" :title="cardTitle(item)">{{ cardTitle(item) }}</p>
              <p class="mt-0.5 line-clamp-1 text-[10px] text-mist" :title="`Keyword: ${queryString}`">
                Keyword: {{ queryString }}
              </p>
            </div>
          </div>
        </div>

        <div ref="sentinel" class="h-4"></div>

        <div class="mt-5 flex flex-col items-center gap-2">
          <button
            v-if="hasMore"
            type="button"
            class="flex h-10 items-center gap-2 rounded-sm border border-edge bg-bay px-5 text-sm font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
            :disabled="isLoadingMore"
            @click="loadMore"
          >
            <LoaderCircle v-if="isLoadingMore" class="h-4 w-4 animate-spin" />
            <span>{{ isLoadingMore ? 'Memuat...' : 'Muat lebih banyak' }}</span>
          </button>
          <p v-else class="text-xs text-mist">Semua hasil yang tersedia sudah ditampilkan.</p>
        </div>
      </div>
    </div>

    <div
      v-if="showProjectPicker"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      @click.self="showProjectPicker = false"
    >
      <div class="w-full max-w-md rounded-sm border border-edge bg-bay p-6 text-ink">
        <div class="mb-4 flex items-center justify-between border-b border-edge pb-3">
          <h2 class="text-lg font-semibold font-barlow">Tambahkan ke proyek</h2>
          <button
            type="button"
            class="flex h-9 w-9 items-center justify-center rounded-sm text-mist hover:text-ink"
            aria-label="Tutup"
            @click="showProjectPicker = false"
          >
            <X class="h-5 w-5" />
          </button>
        </div>
        <p class="mb-3 truncate text-sm text-mist">{{ pendingItem ? cardTitle(pendingItem) : '' }}</p>
        <div v-if="projects.length === 0" class="py-6 text-center text-sm text-mist">
          Belum ada proyek. Buat proyek terlebih dahulu di dashboard.
        </div>
        <template v-else>
          <label class="mb-1 block text-sm text-mist" for="search-project-select">Proyek target</label>
          <select
            id="search-project-select"
            v-model="selectedProject"
            class="mb-4 h-11 w-full rounded-sm border border-edge bg-well px-3 text-ink outline-none focus-visible:border-signal"
          >
            <option v-for="p in projects" :key="p.project_id" :value="String(p.project_id)">
              {{ p.project_name }}
            </option>
          </select>
          <div class="flex gap-3 border-t border-edge pt-4">
            <button
              type="button"
              class="h-11 flex-1 rounded-sm border border-edge bg-well text-sm text-mist hover:text-ink"
              @click="showProjectPicker = false"
            >
              Batal
            </button>
            <button
              type="button"
              class="h-11 flex-1 rounded-sm border border-edge bg-teal-tape text-sm font-medium text-ink hover:brightness-110 disabled:opacity-50"
              :disabled="isAdding || !selectedProject"
              @click="confirmProjectPick"
            >
              {{ isAdding ? 'Menambahkan...' : 'Tambahkan' }}
            </button>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
