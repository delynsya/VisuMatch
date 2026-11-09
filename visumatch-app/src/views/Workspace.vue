<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { 
  Play, 
  Pause, 
  RotateCcw, 
  Search, 
  Trash2, 
  UploadCloud, 
  Download, 
  ArrowLeft, 
  Film, 
  Sliders, 
  FolderArchive, 
  RefreshCw,
  Sparkles
} from 'lucide-vue-next'
import { api } from '../api'
import { showToast } from '../toast'

const route = useRoute()
const router = useRouter()

const projectId = computed(() => route.params.id)
const project = ref(null)
const timeline = ref([])
const activeTab = ref('search') // 'search', 'internal', 'inspector'
const isPlaying = ref(false)

// Pipeline Status
const pipelineStatus = ref({
  stage: 'idle',
  status: 'idle',
  error_message: null
})
let pollInterval = null

// Internal Assets tab data
const internalAssets = ref([])
const isLoadingInternal = ref(false)

// Selected Clip for Inspector
const selectedClip = ref(null)
const clipStart = ref(0)
const clipEnd = ref(5)
const isPatchingClip = ref(false)
const isRegenerating = ref(false)
const regenKeyword = ref('')

// A-Roll Media Player & Playhead
const arollMedia = computed(() => project.value?.media_aroll?.[0] || null)
const arollVideoRef = ref(null)
const arollAudioRef = ref(null)
const currentTime = ref(0)

const arollStreamUrl = computed(() => {
  if (!arollMedia.value || !projectId.value) return null
  const token = localStorage.getItem('token') || ''
  const baseUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000/api/v1'
  return `${baseUrl}/projects/${projectId.value}/aroll/stream?token=${encodeURIComponent(token)}`
})

const isAudioARoll = computed(() => {
  if (!arollMedia.value) return false
  const ext = arollMedia.value.file_name?.toLowerCase() || ''
  return ext.endsWith('.mp3') || ext.endsWith('.wav') || ext.endsWith('.mpeg') || ext.endsWith('.ogg')
})

// Timeline Playhead & Ruler
const maxTimelineDuration = computed(() => {
  const arollDur = project.value?.media_aroll?.[0]?.duration || 60
  const maxEnd = timeline.value.reduce((acc, cur) => Math.max(acc, cur.end_pos), arollDur)
  return Math.max(maxEnd, 60)
})

const playheadPercent = computed(() => {
  const dur = maxTimelineDuration.value || 60
  return Math.min((currentTime.value / dur) * 100, 100)
})

const onARollTimeUpdate = (e) => {
  currentTime.value = e.target.currentTime || 0
}

const onARollPlay = () => {
  isPlaying.value = true
}

const onARollPause = () => {
  isPlaying.value = false
}

// Timecode formatter: HH:MM:SS:FF (assume 30fps)
const formatTimecode = (seconds) => {
  const s = Math.max(0, Number(seconds) || 0)
  const hrs = Math.floor(s / 3600)
  const mins = Math.floor((s % 3600) / 60)
  const secs = Math.floor(s % 60)
  const frames = Math.floor((s - Math.floor(s)) * 30)
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)}:${pad(frames)}`
}

// A-Roll Upload & Drag-Drop
const fileInput = ref(null)
const isUploading = ref(false)
const isDraggingOver = ref(false)

// Search Manual B-Roll
const searchInputRef = ref(null)
const searchQuery = ref('')
const searchSource = ref('all') // all, external, internal
const isSearching = ref(false)
const searchResults = ref([])
const searchWarnings = ref([])
const addingClipId = ref(null)

// Current Preview
const previewUrl = computed(() => {
  if (selectedClip.value) {
    if (selectedClip.value.b_roll?.source_url) return selectedClip.value.b_roll.source_url
    if (selectedClip.value.asset?.file_path) {
      const baseUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000/api/v1'
      const origin = baseUrl.replace(/\/api\/v1\/?$/, '')
      return `${origin}/storage/${selectedClip.value.asset.file_path}`
    }
  }
  const firstWithUrl = timeline.value.find(t => t.b_roll?.source_url || t.asset?.file_path)
  if (firstWithUrl) {
    if (firstWithUrl.b_roll?.source_url) return firstWithUrl.b_roll.source_url
    if (firstWithUrl.asset?.file_path) {
      const baseUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000/api/v1'
      const origin = baseUrl.replace(/\/api\/v1\/?$/, '')
      return `${origin}/storage/${firstWithUrl.asset.file_path}`
    }
  }
  return null
})

// Pipeline stages strip definition
const pipelineStages = [
  { key: 'transcribe', label: 'Transkrip' },
  { key: 'keywords', label: 'Kata kunci' },
  { key: 'fetch_broll', label: 'B-Roll' },
  { key: 'sync_timeline', label: 'Timeline' },
]

const stageOrder = {
  idle: -1,
  init: 0,
  transcribe: 0,
  transcribing: 0,
  keywords: 1,
  fetch_broll: 2,
  sync_timeline: 3,
  completed: 4
}

const getStepState = (stageKey, index) => {
  const currentStage = pipelineStatus.value.stage
  const status = pipelineStatus.value.status

  if (status === 'failed') {
    if (currentStage === stageKey) return 'gagal'
  }
  if (status === 'completed') {
    return 'selesai'
  }

  const currentIdx = stageOrder[currentStage] ?? -1
  if (currentIdx > index) return 'selesai'
  if (currentIdx === index) {
    return (status === 'processing' || status === 'running') ? 'memproses' : 'selesai'
  }
  return 'belum'
}

// Load Project Details
const loadProjectDetail = async () => {
  if (!projectId.value) return
  try {
    const res = await api.getProjectDetail(projectId.value)
    project.value = res.project
    if (res.project?.timeline_edl) {
      timeline.value = res.project.timeline_edl
    }
    if (res.project?.pipeline_status) {
      pipelineStatus.value = res.project.pipeline_status
    }
  } catch (err) {
    // Handled
  }
}

// Load Timeline
const loadTimeline = async () => {
  if (!projectId.value) return
  try {
    const res = await api.getTimeline(projectId.value)
    timeline.value = res.timeline || []
    if (selectedClip.value) {
      const refreshed = timeline.value.find(t => t.edl_id === selectedClip.value.edl_id)
      if (refreshed) {
        selectClip(refreshed)
      } else {
        selectedClip.value = null
      }
    }
  } catch (err) {
    // Handled
  }
}

// Load Internal Assets
const loadInternalAssets = async () => {
  isLoadingInternal.value = true
  try {
    const res = await api.getAssets()
    internalAssets.value = res.assets || []
  } catch (err) {
    // Handled
  } finally {
    isLoadingInternal.value = false
  }
}

// Poll Pipeline
const checkPipeline = async () => {
  if (!projectId.value) return
  try {
    const status = await api.getPipelineStatus(projectId.value)
    pipelineStatus.value = status

    if (status.status === 'completed' || status.status === 'failed') {
      stopPolling()
      if (status.status === 'completed') {
        showToast('Pipeline selesai memproses klip', 'success')
        await loadTimeline()
        await loadProjectDetail()
      } else if (status.status === 'failed') {
        showToast(status.error_message ? `Pipeline gagal: ${status.error_message}` : 'Pipeline gagal memproses media', 'error')
      }
    }
  } catch (err) {
    stopPolling()
  }
}

const startPolling = () => {
  stopPolling()
  pollInterval = setInterval(checkPipeline, 2000)
}

const stopPolling = () => {
  if (pollInterval) {
    clearInterval(pollInterval)
    pollInterval = null
  }
}

// Upload A-Roll Handler
const triggerUploadARoll = () => {
  if (fileInput.value) {
    fileInput.value.click()
  }
}

const handleFileChange = async (event) => {
  const file = event.target.files?.[0]
  if (!file || !projectId.value) return
  await uploadARollFile(file)
  event.target.value = ''
}

const uploadARollFile = async (file) => {
  isUploading.value = true
  try {
    await api.uploadARoll(projectId.value, file)
    showToast('A-Roll diunggah. Pipeline mulai berjalan', 'success')
    pipelineStatus.value = { stage: 'transcribe', status: 'processing', error_message: null }
    startPolling()
    await loadProjectDetail()
  } catch (err) {
    // Handled
  } finally {
    isUploading.value = false
  }
}

const handleDrop = async (e) => {
  isDraggingOver.value = false
  const file = e.dataTransfer?.files?.[0]
  if (file) {
    await uploadARollFile(file)
  }
}

// Playhead & Playback Controls
const togglePlay = () => {
  const mediaEl = isAudioARoll.value ? arollAudioRef.value : arollVideoRef.value
  if (!mediaEl) return
  if (mediaEl.paused) {
    mediaEl.play()
    isPlaying.value = true
  } else {
    mediaEl.pause()
    isPlaying.value = false
  }
}

const rewindTimeline = () => {
  const mediaEl = isAudioARoll.value ? arollAudioRef.value : arollVideoRef.value
  if (mediaEl) {
    mediaEl.currentTime = 0
  }
  currentTime.value = 0
}

const seekTimeline = (e) => {
  const rect = e.currentTarget.getBoundingClientRect()
  const clickX = e.clientX - rect.left
  const ratio = Math.max(0, Math.min(1, clickX / rect.width))
  const targetTime = ratio * maxTimelineDuration.value
  currentTime.value = targetTime
  const mediaEl = isAudioARoll.value ? arollAudioRef.value : arollVideoRef.value
  if (mediaEl) {
    mediaEl.currentTime = targetTime
  }
}

// Select Clip for editing
const selectClip = (clip) => {
  selectedClip.value = clip
  clipStart.value = clip.start_pos
  clipEnd.value = clip.end_pos
  regenKeyword.value = clip.b_roll?.search_query || clip.asset?.title || ''
  activeTab.value = 'inspector'
}

// Patch Clip
const handlePatchClip = async () => {
  if (!selectedClip.value || !projectId.value) return
  isPatchingClip.value = true
  try {
    const res = await api.patchTimeline(projectId.value, selectedClip.value.edl_id, {
      start_pos: parseFloat(clipStart.value),
      end_pos: parseFloat(clipEnd.value),
    })
    showToast('Posisi klip diperbarui', 'success')
    selectedClip.value = res.timeline_item
    await loadTimeline()
  } catch (err) {
    // Handled
  } finally {
    isPatchingClip.value = false
  }
}

// Regenerate Clip
const handleRegenerateClip = async () => {
  if (!selectedClip.value) return
  isRegenerating.value = true
  try {
    const res = await api.regenerateTimeline(selectedClip.value.edl_id, regenKeyword.value.trim() || undefined)
    showToast('Klip B-Roll diperbarui', 'success')
    selectedClip.value = res.timeline_item
    await loadTimeline()
  } catch (err) {
    // Handled
  } finally {
    isRegenerating.value = false
  }
}

// Delete Clip
const handleDeleteClip = async (edlId) => {
  const targetId = edlId || selectedClip.value?.edl_id
  if (!targetId) return
  if (!window.confirm('Hapus klip ini dari timeline?')) return
  try {
    await api.deleteTimeline(targetId)
    showToast('Klip dihapus', 'success')
    if (selectedClip.value?.edl_id === targetId) {
      selectedClip.value = null
      activeTab.value = 'search'
    }
    await loadTimeline()
  } catch (err) {
    // Handled
  }
}

// Search B-Roll Manual
const handleSearchBroll = async () => {
  if (!searchQuery.value.trim() || searchQuery.value.trim().length < 2) {
    showToast('Masukkan minimal 2 karakter pencarian', 'info')
    return
  }
  isSearching.value = true
  searchResults.value = []
  searchWarnings.value = []
  try {
    const res = await api.searchBroll({
      q: searchQuery.value.trim(),
      source: searchSource.value,
      per_page: 8,
    })
    searchResults.value = res.results || []
    searchWarnings.value = res.warnings || []
  } catch (err) {
    // Handled
  } finally {
    isSearching.value = false
  }
}

// Add to timeline from search
const handleAddToTimeline = async (item) => {
  if (!projectId.value) return
  addingClipId.value = item.id
  try {
    const lastClip = [...timeline.value].sort((a, b) => b.end_pos - a.end_pos)[0]
    const startPos = lastClip ? lastClip.end_pos : 0

    const payload = {
      source: item.source || (item.asset_id ? 'internal' : 'external'),
      start_pos: startPos,
      track_layer: 'V2',
    }

    if (payload.source === 'external') {
      payload.provider = item.provider || 'pexels'
      payload.preview_url = item.preview_url || item.thumbnail_url
      payload.q = searchQuery.value || item.title
      payload.external_id = String(item.id)
    } else {
      payload.asset_id = item.asset_id || item.id
    }

    await api.addTimelineFromSearch(projectId.value, payload)
    showToast('Klip ditambahkan ke timeline', 'success')
    await loadTimeline()
  } catch (err) {
    // Handled
  } finally {
    addingClipId.value = null
  }
}

// Add internal asset directly to timeline
const handleAddInternalToTimeline = async (asset) => {
  if (!projectId.value) return
  addingClipId.value = asset.asset_id
  try {
    const lastClip = [...timeline.value].sort((a, b) => b.end_pos - a.end_pos)[0]
    const startPos = lastClip ? lastClip.end_pos : 0

    const payload = {
      source: 'internal',
      asset_id: asset.asset_id,
      start_pos: startPos,
      track_layer: 'V2',
    }

    await api.addTimelineFromSearch(projectId.value, payload)
    showToast('Aset internal ditambahkan ke timeline', 'success')
    await loadTimeline()
  } catch (err) {
    // Handled
  } finally {
    addingClipId.value = null
  }
}

// Export Timeline XML
const handleExportXml = async () => {
  if (!projectId.value) return
  try {
    const blob = await api.exportTimeline(projectId.value, 'xml')
    const url = window.URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${project.value?.project_name || 'timeline'}.xml`
    document.body.appendChild(a)
    a.click()
    window.URL.revokeObjectURL(url)
    document.body.removeChild(a)
    showToast('File XML diunduh', 'success')
  } catch (err) {
    // Handled
  }
}

// Style for timeline clips
const getClipStyle = (clip) => {
  const total = maxTimelineDuration.value
  const left = (clip.start_pos / total) * 100
  const width = Math.max(((clip.end_pos - clip.start_pos) / total) * 100, 2)
  return {
    left: `${left}%`,
    width: `${width}%`,
  }
}

// Keyboard shortcuts: Space (play/pause), "/" (focus search), Delete (delete clip)
const handleGlobalKeydown = (e) => {
  const tag = document.activeElement?.tagName
  const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'

  if (e.code === 'Space' && !isInput) {
    e.preventDefault()
    togglePlay()
    return
  }

  if (e.key === '/' && !isInput) {
    e.preventDefault()
    activeTab.value = 'search'
    setTimeout(() => {
      searchInputRef.value?.focus()
    }, 50)
    return
  }

  if ((e.key === 'Delete' || e.key === 'Backspace') && !isInput && selectedClip.value) {
    e.preventDefault()
    handleDeleteClip(selectedClip.value.edl_id)
    return
  }

  if (e.key === 'Escape') {
    selectedClip.value = null
  }
}

const formatResolution = (res) => {
  if (res === '1080p') return '16:9'
  if (res === '720p') return '9:16'
  if (res === '1:1') return '1:1'
  return res || '16:9'
}

onMounted(async () => {
  window.addEventListener('keydown', handleGlobalKeydown)

  if (!projectId.value) {
    try {
      const res = await api.getProjects()
      if (res.projects?.length > 0) {
        router.replace(`/workspace/${res.projects[0].project_id}`)
        return
      } else {
        router.replace('/dashboard')
        return
      }
    } catch {
      router.replace('/dashboard')
      return
    }
  }

  await loadProjectDetail()
  await loadTimeline()
  await loadInternalAssets()

  if (pipelineStatus.value?.status === 'running' || pipelineStatus.value?.status === 'processing') {
    startPolling()
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleGlobalKeydown)
  stopPolling()
})
</script>

<template>
  <div class="h-[calc(100vh-72px)] w-full bg-well flex flex-col font-sans text-sm text-ink overflow-hidden select-none">
    
    <!-- Input File Tersembunyi untuk Upload A-Roll -->
    <input 
      type="file" 
      ref="fileInput" 
      @change="handleFileChange" 
      accept="video/*,audio/*" 
      class="hidden" 
    />

    <!-- ================================================================= -->
    <!-- BILAH PROYEK (ATAS)                                               -->
    <!-- ================================================================= -->
    <header class="h-[56px] bg-bay border-b border-edge px-4 flex items-center justify-between shrink-0">
      
      <!-- Sisi Kiri: Kembali, Nama Proyek, Metadata -->
      <div class="flex items-center gap-3 min-w-0">
        <button 
          type="button"
          @click="router.push('/dashboard')" 
          class="h-[40px] w-[40px] text-mist hover:text-ink rounded-sm border border-edge bg-well hover:bg-edge transition-colors cursor-pointer flex items-center justify-center shrink-0"
          title="Kembali ke Dashboard"
          aria-label="Kembali ke Dashboard"
        >
          <ArrowLeft class="w-4 h-4" />
        </button>

        <div class="flex items-center gap-2.5 min-w-0">
          <span class="font-semibold text-ink text-base truncate max-w-[180px] sm:max-w-xs md:max-w-md">
            {{ project?.project_name || 'Memuat proyek...' }}
          </span>
          <span class="text-mist font-mono text-xs px-2 py-0.5 bg-well border border-edge rounded-sm">
            {{ formatResolution(project?.resolution) }}
          </span>
          <span class="text-mist font-barlow tabular-nums text-sm hidden sm:inline">
            {{ arollMedia ? `${arollMedia.duration}s` : '0s' }}
          </span>
        </div>
      </div>

      <!-- Tengah: Strip 4 Langkah Pipeline (Status Tipis) -->
      <nav aria-label="Langkah pipeline" class="hidden lg:flex items-center gap-1 bg-well border border-edge rounded-sm px-3 py-1">
        <template v-for="(step, idx) in pipelineStages" :key="step.key">
          <div class="flex items-center gap-2 py-0.5 px-2">
            <!-- Penanda status tipis persegi 4px (bukan pil/lencana bulat) -->
            <span 
              class="w-2 h-2 rounded-[2px]"
              :class="{
                'bg-moss': getStepState(step.key, idx) === 'selesai',
                'bg-ochre': getStepState(step.key, idx) === 'memproses',
                'bg-signal': getStepState(step.key, idx) === 'gagal',
                'bg-edge': getStepState(step.key, idx) === 'belum',
              }"
            ></span>
            <span 
              class="text-xs font-medium"
              :class="{
                'text-ink': getStepState(step.key, idx) === 'memproses' || getStepState(step.key, idx) === 'selesai',
                'text-mist': getStepState(step.key, idx) === 'belum',
                'text-signal': getStepState(step.key, idx) === 'gagal',
              }"
            >
              {{ step.label }}
            </span>
          </div>
          <span v-if="idx < pipelineStages.length - 1" class="text-edge font-mono text-xs">/</span>
        </template>
      </nav>

      <!-- Sisi Kanan: Aksi Ekspor & Upload -->
      <div class="flex items-center gap-2.5 shrink-0">
        <button 
          type="button"
          @click="triggerUploadARoll" 
          :disabled="isUploading"
          class="h-[40px] bg-well hover:bg-edge text-ink px-3.5 rounded-sm border border-edge transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-50 text-sm font-medium"
          title="Unggah berkas audio atau video A-Roll"
        >
          <UploadCloud class="w-4 h-4 text-mist" />
          <span class="hidden sm:inline">{{ isUploading ? 'Mengunggah...' : 'Unggah A-Roll' }}</span>
        </button>

        <button 
          type="button"
          @click="handleExportXml"
          class="h-[40px] bg-teal-tape hover:brightness-110 text-ink px-4 rounded-sm border border-edge transition-colors font-medium flex items-center gap-2 cursor-pointer text-sm"
          title="Ekspor Final Cut Pro XML"
        >
          <Download class="w-4 h-4" />
          <span>Ekspor XML</span>
        </button>
      </div>
    </header>

    <!-- Error Banner jika pipeline gagal -->
    <div 
      v-if="pipelineStatus.status === 'failed'" 
      class="bg-well border-b border-signal px-4 py-2.5 text-sm text-ink flex items-center justify-between shrink-0"
      role="alert"
    >
      <div class="flex items-center gap-2">
        <span class="text-signal font-semibold">Gagal memproses media:</span>
        <span class="text-mist">{{ pipelineStatus.error_message || 'Terjadi kesalahan pemrosesan otomatis.' }}</span>
      </div>
      <button 
        type="button"
        @click="triggerUploadARoll" 
        class="text-signal underline hover:brightness-125 cursor-pointer text-sm font-medium"
      >
        Unggah ulang A-Roll
      </button>
    </div>

    <!-- ================================================================= -->
    <!-- AREA TENGAH: MONITOR (KIRI ATAS) + PANEL BERTAB (KANAN ATAS)       -->
    <!-- ================================================================= -->
    <div class="flex-1 flex flex-col lg:flex-row overflow-hidden min-h-0">
      
      <!-- MONITOR KIRI ATAS: Pemutar Video / Audio & Timecode -->
      <section class="flex-1 bg-well p-4 flex flex-col justify-between overflow-hidden border-b lg:border-b-0 lg:border-r border-edge">
        
        <!-- Header Monitor -->
        <div class="flex items-center justify-between pb-3 mb-3 border-b border-edge shrink-0 text-mist">
          <div class="flex items-center gap-2.5 min-w-0">
            <Film class="w-4 h-4 text-mist shrink-0" />
            <span class="font-medium text-ink text-sm truncate">
              {{ selectedClip ? (selectedClip.b_roll?.search_query || selectedClip.asset?.title || 'Klip terpilih') : (arollMedia ? arollMedia.file_name : 'Monitor utama') }}
            </span>
            <span v-if="selectedClip" class="text-xs text-ochre font-mono shrink-0">
              [V2 {{ selectedClip.start_pos }}s - {{ selectedClip.end_pos }}s]
            </span>
          </div>

          <!-- Timecode Berjalan (Barlow Semi Condensed tabular-nums) -->
          <div class="flex items-center gap-2.5 shrink-0">
            <span class="text-xs uppercase font-mono text-mist">Timecode</span>
            <span class="font-barlow font-bold text-xl text-ink tabular-nums tracking-wide bg-bay px-3 py-1 rounded-sm border border-edge">
              {{ formatTimecode(currentTime) }}
            </span>
          </div>
        </div>

        <!-- Kanvas Video / Audio -->
        <div class="flex-1 bg-bay border border-edge rounded-sm flex items-center justify-center overflow-hidden relative min-h-[220px]">
          
          <!-- Pratinjau Klip Terpilih (atau item timeline) -->
          <video 
            v-if="previewUrl"
            :src="previewUrl"
            controls
            playsinline
            class="max-h-full max-w-full object-contain"
          ></video>

          <!-- Fallback Pemutar A-Roll jika video -->
          <video 
            v-else-if="arollStreamUrl && !isAudioARoll"
            ref="arollVideoRef"
            :src="arollStreamUrl"
            @timeupdate="onARollTimeUpdate"
            @play="onARollPlay"
            @pause="onARollPause"
            controls
            playsinline
            class="max-h-full max-w-full object-contain"
          ></video>

          <!-- Pemutar Audio A-Roll -->
          <div v-else-if="arollStreamUrl && isAudioARoll" class="p-6 text-center w-full max-w-md">
            <div class="mb-3 text-mist">
              <span class="font-mono text-xs block mb-1">BERKAS AUDIO A-ROLL</span>
              <span class="text-ink font-semibold text-base">{{ arollMedia.file_name }}</span>
            </div>
            <audio 
              ref="arollAudioRef"
              :src="arollStreamUrl"
              @timeupdate="onARollTimeUpdate"
              @play="onARollPlay"
              @pause="onARollPause"
              controls
              class="w-full"
            ></audio>
          </div>

          <!-- Kondisi Kosong Monitor -->
          <div v-else class="text-center p-6 max-w-sm text-mist">
            <div class="w-12 h-12 border border-edge rounded-sm flex items-center justify-center mx-auto mb-3 text-mist bg-well">
              <Film class="w-6 h-6" />
            </div>
            <p class="text-ink font-medium text-base mb-1">Belum ada media</p>
            <p class="text-sm leading-relaxed mb-4 text-mist">
              Unggah berkas A-Roll atau pilih klip B-Roll untuk menampilkan pratinjau playback.
            </p>
            <button 
              type="button"
              @click="triggerUploadARoll"
              class="h-[44px] px-5 bg-well hover:bg-edge text-ink text-sm font-medium rounded-sm border border-edge transition-colors cursor-pointer"
            >
              Unggah A-Roll
            </button>
          </div>
        </div>

        <!-- Kontrol Transport & Timecode Bar -->
        <div class="pt-3 mt-3 border-t border-edge flex items-center justify-between shrink-0 text-mist">
          <div class="flex items-center gap-2">
            <button 
              type="button"
              @click="rewindTimeline"
              class="h-[44px] w-[44px] bg-bay hover:bg-edge text-ink rounded-sm border border-edge transition-colors cursor-pointer flex items-center justify-center"
              title="Kembali ke awal"
              aria-label="Kembali ke awal"
            >
              <RotateCcw class="w-4 h-4" />
            </button>
            <button 
              type="button"
              @click="togglePlay"
              class="h-[44px] px-4 bg-bay hover:bg-edge text-ink rounded-sm border border-edge transition-colors cursor-pointer flex items-center gap-2 text-sm font-medium"
              title="Putar atau jeda (Spasi)"
              aria-label="Putar atau jeda"
            >
              <Pause v-if="isPlaying" class="w-4 h-4" />
              <Play v-else class="w-4 h-4" />
              <span>{{ isPlaying ? 'Jeda' : 'Putar' }}</span>
            </button>
          </div>

          <div class="flex items-center gap-3 font-mono text-xs">
            <span>POS: <strong class="text-ink font-barlow tabular-nums text-sm">{{ currentTime.toFixed(1) }}s</strong></span>
            <span class="text-edge">/</span>
            <span>DUR: <strong class="text-ink font-barlow tabular-nums text-sm">{{ maxTimelineDuration.toFixed(1) }}s</strong></span>
            <span class="text-edge">/</span>
            <span class="text-mist hidden sm:inline">PINTASAN: Spasi / Delete</span>
          </div>
        </div>
      </section>

      <!-- PANEL KANAN ATAS: BERTAB (Cari B-Roll, Aset Internal, Inspektur) -->
      <aside class="w-full lg:w-[420px] bg-bay flex flex-col shrink-0 overflow-hidden">
        
        <!-- Tab Headers (Tinggi 48px) -->
        <div class="flex border-b border-edge text-sm shrink-0">
          <button 
            type="button"
            @click="activeTab = 'search'" 
            class="flex-1 h-[48px] px-3 text-center transition-colors cursor-pointer flex items-center justify-center gap-2 border-b-2"
            :class="activeTab === 'search' ? 'border-teal-tape text-ink font-medium bg-well/40' : 'border-transparent text-mist hover:text-ink'"
          >
            <Search class="w-4 h-4" />
            <span>Cari B-Roll</span>
          </button>
          
          <button 
            type="button"
            @click="activeTab = 'internal'" 
            class="flex-1 h-[48px] px-3 text-center transition-colors cursor-pointer flex items-center justify-center gap-2 border-b-2"
            :class="activeTab === 'internal' ? 'border-teal-tape text-ink font-medium bg-well/40' : 'border-transparent text-mist hover:text-ink'"
          >
            <FolderArchive class="w-4 h-4" />
            <span>Aset internal</span>
          </button>

          <button 
            type="button"
            @click="activeTab = 'inspector'" 
            class="flex-1 h-[48px] px-3 text-center transition-colors cursor-pointer flex items-center justify-center gap-2 border-b-2"
            :class="activeTab === 'inspector' ? 'border-teal-tape text-ink font-medium bg-well/40' : 'border-transparent text-mist hover:text-ink'"
          >
            <Sliders class="w-4 h-4" />
            <span>Inspektur</span>
            <span v-if="selectedClip" class="w-2 h-2 rounded-[2px] bg-ochre"></span>
          </button>
        </div>

        <!-- KONTEN TAB: CARI B-ROLL -->
        <div v-if="activeTab === 'search'" class="flex-1 flex flex-col overflow-hidden">
          <div class="p-4 border-b border-edge space-y-3 shrink-0">
            <div class="flex gap-2">
              <input 
                ref="searchInputRef"
                v-model="searchQuery" 
                @keyup.enter="handleSearchBroll" 
                type="text" 
                placeholder="Cari klip (tekan '/' untuk fokus)..." 
                class="flex-1 h-[44px] bg-well border border-edge rounded-sm px-3 text-sm text-ink placeholder:text-mist/50 outline-none focus-visible:border-signal" 
              />
              <button 
                type="button"
                @click="handleSearchBroll" 
                :disabled="isSearching"
                class="h-[44px] bg-well hover:bg-edge text-ink px-4 rounded-sm border border-edge transition-colors cursor-pointer disabled:opacity-50 font-medium text-sm"
              >
                {{ isSearching ? 'Mencari...' : 'Cari' }}
              </button>
            </div>

            <!-- Filter Sumber -->
            <div class="flex items-center justify-between text-xs text-mist pt-1">
              <span>Sumber:</span>
              <div class="flex items-center gap-4">
                <label class="cursor-pointer flex items-center gap-1.5">
                  <input type="radio" v-model="searchSource" value="all" />
                  <span>Semua</span>
                </label>
                <label class="cursor-pointer flex items-center gap-1.5">
                  <input type="radio" v-model="searchSource" value="external" />
                  <span>Eksternal</span>
                </label>
                <label class="cursor-pointer flex items-center gap-1.5">
                  <input type="radio" v-model="searchSource" value="internal" />
                  <span>Internal</span>
                </label>
              </div>
            </div>

            <!-- Warnings -->
            <div v-if="searchWarnings.length > 0" class="text-xs text-ochre bg-well p-2.5 rounded-sm border border-edge space-y-1">
              <p v-for="w in searchWarnings" :key="w">{{ w }}</p>
            </div>
          </div>

          <!-- Hasil Pencarian Klip -->
          <div class="flex-1 overflow-y-auto p-4">
            <div v-if="isSearching" class="py-12 text-center text-mist">
              <span class="font-mono text-sm block">Mencari stok klip B-Roll...</span>
            </div>

            <div v-else-if="searchResults.length === 0" class="py-12 text-center text-mist">
              <p class="mb-1 text-ink font-medium">Belum ada hasil pencarian</p>
              <p class="text-xs leading-relaxed max-w-xs mx-auto">
                Ketik kata kunci untuk menelusuri katalog video Pexels, Pixabay, atau aset studio internal.
              </p>
            </div>

            <!-- Grid Klip B-Roll -->
            <div v-else class="grid grid-cols-2 gap-3">
              <div 
                v-for="item in searchResults" 
                :key="item.id"
                class="bg-well border border-edge rounded-sm overflow-hidden flex flex-col"
                :class="item.source === 'internal' || item.asset_id ? 'border-b-2 border-b-moss' : 'border-b-2 border-b-ochre'"
              >
                <div class="relative aspect-video bg-black overflow-hidden">
                  <img 
                    :src="item.thumbnail_url" 
                    :alt="item.title" 
                    class="w-full h-full object-cover" 
                  />
                  <span class="absolute top-1.5 left-1.5 bg-bay/90 text-mist text-[10px] font-mono uppercase px-1.5 py-0.5 rounded-sm border border-edge">
                    {{ item.provider || item.source }}
                  </span>
                  <span v-if="item.duration" class="absolute bottom-1.5 right-1.5 bg-well/90 text-ink text-xs font-barlow tabular-nums px-1.5 py-0.5 rounded-sm">
                    {{ item.duration }}s
                  </span>
                </div>

                <div class="p-2.5 flex flex-col justify-between flex-1 gap-2.5">
                  <p class="text-xs text-ink truncate font-medium" :title="item.title">
                    {{ item.title || 'Klip B-Roll' }}
                  </p>
                  <button 
                    type="button"
                    @click="handleAddToTimeline(item)"
                    :disabled="addingClipId === item.id"
                    class="w-full h-[36px] bg-bay hover:bg-edge text-ink text-xs font-medium rounded-sm border border-edge transition-colors cursor-pointer disabled:opacity-50 text-center flex items-center justify-center"
                  >
                    {{ addingClipId === item.id ? 'Menambahkan...' : 'Tambahkan ke V2' }}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- KONTEN TAB: ASET INTERNAL (MOSS) -->
        <div v-if="activeTab === 'internal'" class="flex-1 flex flex-col overflow-hidden">
          <div class="p-4 border-b border-edge flex items-center justify-between shrink-0">
            <span class="text-mist font-mono text-xs uppercase">Katalog Studio Internal</span>
            <button 
              type="button"
              @click="loadInternalAssets" 
              class="h-[36px] px-3 bg-well hover:bg-edge text-mist hover:text-ink rounded-sm border border-edge transition-colors cursor-pointer flex items-center gap-1.5 text-xs"
              title="Segarkan daftar aset"
            >
              <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': isLoadingInternal }" />
              <span>Segarkan</span>
            </button>
          </div>

          <div class="flex-1 overflow-y-auto p-4 space-y-2.5">
            <div v-if="isLoadingInternal" class="py-12 text-center text-mist">
              <span class="font-mono text-sm">Memuat aset studio...</span>
            </div>

            <div v-else-if="internalAssets.length === 0" class="py-12 text-center text-mist">
              <p class="text-ink mb-1 font-medium">Belum ada aset internal</p>
              <p class="text-xs leading-relaxed max-w-xs mx-auto">
                Aset internal yang diunggah administrator akan tampil di sini dan dapat disematkan ke track V2.
              </p>
            </div>

            <div 
              v-else 
              v-for="asset in internalAssets" 
              :key="asset.asset_id"
              class="bg-well border border-edge rounded-sm p-3 flex items-center justify-between gap-3"
            >
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2 mb-1">
                  <span class="w-2.5 h-2.5 rounded-[2px] bg-moss shrink-0"></span>
                  <p class="text-ink font-medium text-sm truncate">{{ asset.title }}</p>
                </div>
                <div class="flex items-center gap-3 text-xs text-mist font-mono">
                  <span>{{ asset.file_type || 'Media' }}</span>
                  <span v-if="asset.duration" class="font-barlow tabular-nums">{{ asset.duration }}s</span>
                </div>
              </div>

              <button 
                type="button"
                @click="handleAddInternalToTimeline(asset)"
                :disabled="addingClipId === asset.asset_id"
                class="h-[36px] bg-bay hover:bg-edge text-ink text-xs font-medium px-3 rounded-sm border border-edge transition-colors cursor-pointer disabled:opacity-50 shrink-0"
              >
                {{ addingClipId === asset.asset_id ? 'Menambahkan...' : 'Tambahkan ke V2' }}
              </button>
            </div>
          </div>
        </div>

        <!-- KONTEN TAB: INSPEKTUR KLIP -->
        <div v-if="activeTab === 'inspector'" class="flex-1 overflow-y-auto p-4 space-y-4">
          <div v-if="selectedClip" class="space-y-4">
            
            <!-- Metadata Klip -->
            <div class="bg-well border border-edge rounded-sm p-4 space-y-2">
              <div class="flex items-center justify-between">
                <span class="font-mono text-xs uppercase text-mist">ID Klip: {{ selectedClip.edl_id }}</span>
                <span 
                  class="px-2 py-0.5 rounded-[2px] text-xs font-mono uppercase"
                  :class="selectedClip.asset_id ? 'bg-moss/20 text-moss border border-moss/40' : 'bg-ochre/20 text-ochre border border-ochre/40'"
                >
                  {{ selectedClip.asset_id ? 'Aset Internal' : 'B-Roll Eksternal' }}
                </span>
              </div>
              <p class="text-ink font-medium text-sm break-words">
                {{ selectedClip.b_roll?.search_query || selectedClip.asset?.title || 'Klip B-Roll' }}
              </p>
              <p class="text-mist text-xs font-mono">
                Track: {{ selectedClip.track_layer }}
              </p>
            </div>

            <!-- Pengaturan Rentang Waktu (Start / End) -->
            <div class="bg-well border border-edge rounded-sm p-4 space-y-3">
              <span class="font-mono text-xs text-mist uppercase block">Rentang Posisi</span>
              
              <div class="grid grid-cols-2 gap-3">
                <div>
                  <label for="clip-start-input" class="block text-mist text-xs mb-1.5">Mulai (detik)</label>
                  <input 
                    id="clip-start-input"
                    v-model.number="clipStart" 
                    type="number" 
                    step="0.5" 
                    min="0"
                    class="w-full h-[40px] bg-bay border border-edge rounded-sm px-3 text-ink font-barlow tabular-nums text-sm outline-none focus-visible:border-signal" 
                  />
                </div>

                <div>
                  <label for="clip-end-input" class="block text-mist text-xs mb-1.5">Selesai (detik)</label>
                  <input 
                    id="clip-end-input"
                    v-model.number="clipEnd" 
                    type="number" 
                    step="0.5" 
                    min="0.1"
                    class="w-full h-[40px] bg-bay border border-edge rounded-sm px-3 text-ink font-barlow tabular-nums text-sm outline-none focus-visible:border-signal" 
                  />
                </div>
              </div>

              <div class="text-xs text-mist font-barlow tabular-nums">
                Durasi klip: {{ Math.max(0, clipEnd - clipStart).toFixed(1) }}s
              </div>

              <button 
                type="button"
                @click="handlePatchClip" 
                :disabled="isPatchingClip"
                class="w-full h-[44px] bg-teal-tape hover:brightness-110 text-ink rounded-sm border border-edge transition-colors font-medium cursor-pointer disabled:opacity-50 text-sm"
              >
                {{ isPatchingClip ? 'Menyimpan...' : 'Simpan posisi' }}
              </button>
            </div>

            <!-- Regenerasi Klip dengan Kata Kunci -->
            <div class="bg-well border border-edge rounded-sm p-4 space-y-3">
              <div class="flex items-center gap-2">
                <Sparkles class="w-4 h-4 text-ochre" />
                <span class="font-mono text-xs text-mist uppercase">Regenerasi Klip</span>
              </div>
              <p class="text-xs text-mist leading-relaxed">
                Ganti klip ini dengan hasil penelusuran baru memakai kata kunci alternatif:
              </p>
              
              <input 
                v-model="regenKeyword" 
                type="text" 
                placeholder="Kata kunci alternatif..." 
                class="w-full h-[40px] bg-bay border border-edge rounded-sm px-3 text-ink text-sm outline-none focus-visible:border-signal" 
              />

              <button 
                type="button"
                @click="handleRegenerateClip" 
                :disabled="isRegenerating"
                class="w-full h-[44px] bg-bay hover:bg-edge text-ink rounded-sm border border-edge transition-colors cursor-pointer disabled:opacity-50 font-medium text-sm"
              >
                {{ isRegenerating ? 'Memproses...' : 'Regenerasi klip' }}
              </button>
            </div>

            <!-- Tombol Hapus Klip -->
            <button 
              type="button"
              @click="handleDeleteClip(selectedClip.edl_id)" 
              class="w-full h-[44px] bg-well hover:bg-edge text-signal rounded-sm border border-signal/40 transition-colors cursor-pointer flex items-center justify-center gap-2 font-medium text-sm"
            >
              <Trash2 class="w-4 h-4" />
              <span>Hapus klip (Delete)</span>
            </button>
          </div>

          <!-- Kondisi Kosong Inspektur -->
          <div v-else class="py-16 text-center text-mist">
            <Sliders class="w-8 h-8 mx-auto mb-3 text-mist" />
            <p class="text-ink font-medium text-base mb-1">Belum ada klip terpilih</p>
            <p class="text-xs leading-relaxed max-w-xs mx-auto">
              Klik salah satu klip di track timeline bawah untuk mengatur posisi waktu, mengganti B-Roll, atau menghapus klip.
            </p>
          </div>
        </div>

      </aside>
    </div>

    <!-- ================================================================= -->
    <!-- TIMELINE EDITOR (BAWAH, SELEBAR LAYAR)                            -->
    <!-- ================================================================= -->
    <section class="h-[260px] bg-bay border-t border-edge flex flex-col shrink-0 select-none">
      
      <!-- Toolbar Timeline -->
      <div class="h-[40px] border-b border-edge px-4 flex items-center justify-between shrink-0 text-mist text-xs">
        <div class="flex items-center gap-3">
          <span class="font-mono uppercase text-ink font-semibold">Timeline</span>
          <span class="text-edge">|</span>
          <button 
            type="button"
            @click="loadTimeline" 
            class="hover:text-ink transition-colors flex items-center gap-1.5 cursor-pointer text-xs"
            title="Segarkan data timeline"
          >
            <RefreshCw class="w-3.5 h-3.5" />
            <span>Segarkan</span>
          </button>
        </div>

        <div class="flex items-center gap-4 font-mono text-xs">
          <div class="flex items-center gap-3">
            <div class="flex items-center gap-1.5">
              <span class="w-2.5 h-2.5 rounded-[2px] bg-teal-tape"></span>
              <span>A-Roll</span>
            </div>
            <div class="flex items-center gap-1.5">
              <span class="w-2.5 h-2.5 rounded-[2px] bg-ochre"></span>
              <span>B-Roll Eksternal</span>
            </div>
            <div class="flex items-center gap-1.5">
              <span class="w-2.5 h-2.5 rounded-[2px] bg-moss"></span>
              <span>Aset Internal</span>
            </div>
          </div>
          <span class="text-edge">|</span>
          <span class="font-barlow tabular-nums text-sm">{{ timeline.length }} klip terdaftar</span>
        </div>
      </div>

      <!-- Area Track & Penggaris Waktu -->
      <div class="flex-1 flex overflow-hidden relative">
        
        <!-- Header Track Sisi Kiri -->
        <div class="w-24 bg-bay border-r border-edge shrink-0 flex flex-col font-mono text-xs">
          <!-- Header Penggaris -->
          <div class="h-8 border-b border-edge flex items-center px-3 text-mist text-xs">
            TC
          </div>
          <!-- Label Track V2 -->
          <div class="h-12 border-b border-edge flex items-center justify-between px-3 bg-well/30">
            <span class="font-bold text-ink">V2</span>
            <span class="text-[11px] text-mist">B-Roll</span>
          </div>
          <!-- Label Track A1 -->
          <div class="h-12 border-b border-edge flex items-center justify-between px-3 bg-well/30">
            <span class="font-bold text-ink">A1</span>
            <span class="text-[11px] text-mist">A-Roll</span>
          </div>
        </div>

        <!-- Canvas Track & Ruler Sisi Kanan -->
        <div 
          class="flex-1 bg-well overflow-x-auto relative flex flex-col"
          @dragover.prevent="isDraggingOver = true"
          @dragleave.prevent="isDraggingOver = false"
          @drop.prevent="handleDrop"
        >
          <!-- Penggaris Timecode (Ruler) -->
          <div 
            class="h-8 border-b border-edge bg-bay/60 relative cursor-pointer shrink-0 font-barlow text-xs text-mist tabular-nums overflow-hidden flex items-end select-none"
            @click="seekTimeline"
            title="Klik penggaris untuk melompatkan playhead"
          >
            <div class="w-1/6 border-l border-mist/40 pl-2 pb-1">
              {{ formatTimecode(0) }}
            </div>
            <div class="w-1/6 border-l border-edge pl-2 pb-1">
              {{ formatTimecode(maxTimelineDuration * (1 / 6)) }}
            </div>
            <div class="w-1/6 border-l border-mist/40 pl-2 pb-1">
              {{ formatTimecode(maxTimelineDuration * (2 / 6)) }}
            </div>
            <div class="w-1/6 border-l border-edge pl-2 pb-1">
              {{ formatTimecode(maxTimelineDuration * (3 / 6)) }}
            </div>
            <div class="w-1/6 border-l border-mist/40 pl-2 pb-1">
              {{ formatTimecode(maxTimelineDuration * (4 / 6)) }}
            </div>
            <div class="w-1/6 border-l border-edge pl-2 pb-1">
              {{ formatTimecode(maxTimelineDuration * (5 / 6)) }}
            </div>
          </div>

          <!-- Jalur Tracks -->
          <div class="flex-1 relative p-3 space-y-3 min-w-[700px] overflow-hidden" @click.self="seekTimeline">
            
            <!-- Playhead Garis Vertikal Merah (Signal) -->
            <div 
              class="absolute top-0 bottom-0 w-[2px] bg-signal z-30 pointer-events-none transition-all duration-75"
              :style="{ left: `calc(12px + (100% - 24px) * ${playheadPercent / 100})` }"
            >
              <div class="w-0 h-0 border-l-[4px] border-l-transparent border-r-[4px] border-r-transparent border-t-[6px] border-t-signal -ml-[3px]"></div>
            </div>

            <!-- Track V2: B-Roll Klip -->
            <div class="h-12 bg-bay/80 rounded-[2px] border border-edge relative overflow-hidden">
              <div 
                v-for="clip in timeline" 
                :key="clip.edl_id" 
                :style="getClipStyle(clip)"
                @click.stop="selectClip(clip)"
                class="absolute top-1 bottom-1 rounded-[2px] px-2.5 flex items-center justify-between text-xs text-ink cursor-pointer transition select-none truncate border"
                :class="[
                  selectedClip?.edl_id === clip.edl_id 
                    ? 'ring-2 ring-signal z-20 brightness-110' 
                    : 'hover:brightness-110 z-10',
                  clip.asset_id 
                    ? 'bg-moss border-moss/60' 
                    : 'bg-ochre border-ochre/60'
                ]"
                :title="`${clip.b_roll?.search_query || clip.asset?.title || 'Klip'} (${clip.start_pos}s - ${clip.end_pos}s)`"
              >
                <span class="truncate font-medium text-ink">
                  {{ clip.b_roll?.search_query || clip.asset?.title || 'Klip B-Roll' }}
                </span>
                <span class="text-xs font-barlow tabular-nums opacity-90 ml-1.5">
                  {{ (clip.end_pos - clip.start_pos).toFixed(1) }}s
                </span>
              </div>

              <span v-if="timeline.length === 0" class="absolute inset-0 flex items-center justify-center text-mist/60 text-xs">
                Belum ada klip B-Roll di track V2
              </span>
            </div>

            <!-- Track A1: A-Roll Klip Utama / Zona Drop saat Kosong -->
            <div class="h-12 bg-bay/80 rounded-[2px] border border-edge relative flex items-center px-2 overflow-hidden">
              <div 
                v-if="arollMedia" 
                class="w-full h-10 bg-teal-tape border border-teal-tape/70 rounded-[2px] flex items-center justify-between px-3 text-xs text-ink truncate"
              >
                <div class="flex items-center gap-2 truncate">
                  <Film class="w-4 h-4 shrink-0" />
                  <span class="truncate font-medium">{{ arollMedia.file_name }}</span>
                </div>
                <span class="font-barlow tabular-nums text-xs shrink-0 ml-2">
                  0.0s - {{ arollMedia.duration }}s
                </span>
              </div>

              <!-- Zona Unggah / Seret-Lepas jika A-Roll Kosong -->
              <div 
                v-else
                @click="triggerUploadARoll"
                class="w-full h-10 border border-dashed rounded-[2px] flex items-center justify-center gap-2 text-xs cursor-pointer transition-colors"
                :class="isDraggingOver ? 'border-signal bg-signal/10 text-signal' : 'border-edge hover:border-mist text-mist hover:text-ink'"
              >
                <UploadCloud class="w-4 h-4" />
                <span>Seret berkas video atau audio ke sini, atau klik untuk mengunggah A-Roll</span>
              </div>
            </div>

          </div>
        </div>
      </div>

      <!-- Bilah Status Bawah Timeline -->
      <footer class="h-8 bg-bay border-t border-edge px-4 flex items-center justify-between text-xs text-mist shrink-0">
        <div class="flex items-center gap-4">
          <span>Klip terpilih: <strong class="text-ink font-mono">{{ selectedClip ? selectedClip.edl_id : 'Tidak ada' }}</strong></span>
          <span class="text-edge">|</span>
          <span>Resolusi proyek: <strong class="text-ink font-mono">{{ formatResolution(project?.resolution) }}</strong></span>
        </div>
        <div class="flex items-center gap-2 font-mono text-xs">
          <span class="w-2 h-2 rounded-[2px] bg-moss"></span>
          <span>PENYUNTINGAN AKTIF</span>
        </div>
      </footer>
    </section>

  </div>
</template>
