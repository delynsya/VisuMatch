<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { CircleAlert } from 'lucide-vue-next'
import { api } from '../api'
import { showToast } from '../toast'
import TopBar from '../components/workspace/TopBar.vue'
import AssetPanel from '../components/workspace/AssetPanel.vue'
import PreviewPlayer from '../components/workspace/PreviewPlayer.vue'
import PropertiesPanel from '../components/workspace/PropertiesPanel.vue'
import Timeline from '../components/workspace/Timeline.vue'
import BrollModal from '../components/workspace/BrollModal.vue'
import ExportDialog from '../components/workspace/ExportDialog.vue'
import PanelResizer from '../components/workspace/PanelResizer.vue'
import { usePanelLayout } from '../composables/usePanelLayout'
import { useTimelineHistory } from '../composables/useTimelineHistory'
import { useAudioGraph } from '../composables/useAudioGraph'
import { useTransport } from '../composables/useTransport'
import { useEditorState } from '../composables/useEditorState'
import {
  formatResolution,
  isAudioFileName,
  resolveClipPreviewUrl,
} from '../utils/media'
import { clamp } from '../utils/time'
import { DEFAULT_TEXT_PRESET, resolveTextPreset, textPresetStyle } from '../utils/textOverlay'

const route = useRoute()
const router = useRouter()

const projectId = computed(() => route.params.id)
const project = ref(null)
const timeline = ref([])
const activeTab = ref('ai')

const pipelineStatus = ref({
  stage: 'idle',
  status: 'idle',
  error_message: null,
})
let pollInterval = null

const internalAssets = ref([])
const isLoadingInternal = ref(false)

const selectedClip = ref(null)
const clipStart = ref(0)
const clipEnd = ref(5)
const isPatchingClip = ref(false)
const isRegenerating = ref(false)
const regenKeyword = ref('')

const arollMedia = computed(() => project.value?.media_aroll?.[0] || null)
const selectedAudioClip = ref(null)
const selectedTextClip = ref(null)

const isAutoCaptioning = ref(false)
const captionLanguage = ref('id')
const captionPreset = ref(DEFAULT_TEXT_PRESET)
const captionDrafts = ref([])
const captionMessage = ref('')
const captionError = ref('')

const arollStreamUrl = computed(() => {
  if (!arollMedia.value || !projectId.value) return null
  const token = localStorage.getItem('token') || ''
  const baseUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000/api/v1'
  return `${baseUrl}/projects/${projectId.value}/aroll/stream?token=${encodeURIComponent(token)}`
})

const isAudioARoll = computed(() =>
  isAudioFileName(arollMedia.value?.file_name),
)

const maxTimelineDuration = computed(() => {
  const arollDur = project.value?.media_aroll?.[0]?.duration || 60
  const maxClipEnd = timeline.value.reduce(
    (acc, cur) => Math.max(acc, cur.end_pos),
    arollDur,
  )
  const maxTextEnd = textClips.value.reduce(
    (acc, cur) => Math.max(acc, cur.end),
    maxClipEnd,
  )
  return Math.max(maxTextEnd, 60)
})

const fileInput = ref(null)
const isUploading = ref(false)
const isDraggingOver = ref(false)

const isBrollModalOpen = ref(false)
const isExportDialogOpen = ref(false)
const isGeneratingBroll = ref(false)
const brollContextHint = ref('')
const brollFile = ref(null)
const brollAspectRatio = ref('16:9')
const brollDuration = ref(30)
const brollRangeStart = ref(0)
const brollRangeEnd = ref(60)
const brollMaxClips = ref(12)
const brollMinClipDuration = ref(3)
const brollMaxClipDuration = ref(6)
const brollAppend = ref(false)
const brollAnalysis = ref(null)
const brollWarnings = ref([])
const brollError = ref('')

const searchQuery = ref('')
const searchSource = ref('all')
const isSearching = ref(false)
const searchResults = ref([])
const searchWarnings = ref([])
const addingClipId = ref(null)

const alternativeResults = ref([])
const isSearchingAlternatives = ref(false)

const aspectRatio = ref('16:9')
let aspectInitialized = false

const aiClips = computed(() => timeline.value.filter((clip) => clip.b_roll))

const {
  audioClips,
  brollFades,
  textClips,
  load: loadEditorState,
  syncMedia,
  updateAudioClip,
  splitAudioClip,
  deleteAudioClip,
  addTextClip,
  addTextClips,
  updateTextClip,
  splitTextClip,
  deleteTextClip,
  setBrollFade,
  getBrollFade,
  flush: flushEditorState,
} = useEditorState()

const previewPlayerRef = ref(null)
const audioGraph = useAudioGraph()

const {
  currentTime,
  isPlaying,
  activeBroll,
  videoOpacity,
  play: playTransport,
  pause: pauseTransport,
  toggle: togglePlay,
  seek: seekTimeline,
  rewind: rewindTimeline,
  refresh: refreshTransport,
  syncBroll,
  dispose: disposeTransport,
} = useTransport({
  getAudioEl: () => previewPlayerRef.value?.audioEl || null,
  getArollVideoEl: () => previewPlayerRef.value?.arollVideoEl || null,
  getBrollVideoEl: () => previewPlayerRef.value?.brollVideoEl || null,
  audioClips,
  timeline,
  duration: maxTimelineDuration,
  brollFades,
  hasAudioAroll: isAudioARoll,
  brollUrlFor: resolveClipPreviewUrl,
  graph: audioGraph,
})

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
  completed: 4,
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
    return status === 'processing' || status === 'running' ? 'memproses' : 'selesai'
  }
  return 'belum'
}

const pipelineSteps = computed(() =>
  pipelineStages.map((stage, index) => ({
    ...stage,
    state: getStepState(stage.key, index),
  })),
)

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
    if (!aspectInitialized) {
      aspectRatio.value = formatResolution(res.project?.resolution)
      aspectInitialized = true
    }
  } catch {
    // handled by api
  }
}

const loadTimeline = async () => {
  if (!projectId.value) return
  try {
    const res = await api.getTimeline(projectId.value)
    timeline.value = res.timeline || []
    if (selectedClip.value) {
      const refreshed = timeline.value.find(
        (item) => item.edl_id === selectedClip.value.edl_id,
      )
      if (refreshed) {
        selectClip(refreshed, { resetPlayhead: false })
      } else {
        selectedClip.value = null
      }
    }
  } catch {
    // handled by api
  }
}

const loadInternalAssets = async () => {
  isLoadingInternal.value = true
  try {
    const res = await api.getAssets()
    internalAssets.value = res.assets || []
  } catch {
    // handled by api
  } finally {
    isLoadingInternal.value = false
  }
}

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
        showToast(
          status.error_message
            ? `Pipeline gagal: ${status.error_message}`
            : 'Pipeline gagal memproses media',
          'error',
        )
      }
    }
  } catch {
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

const triggerUploadARoll = () => {
  fileInput.value?.click()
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
    pipelineStatus.value = {
      stage: 'transcribe',
      status: 'processing',
      error_message: null,
    }
    startPolling()
    await loadProjectDetail()
    syncMedia(arollMedia.value, arollStreamUrl.value)
  } catch {
    // handled by api
  } finally {
    isUploading.value = false
  }
}

const handleDrop = async (event) => {
  isDraggingOver.value = false
  const file = event.dataTransfer?.files?.[0]
  if (file) {
    await uploadARollFile(file)
  }
}

const openBrollModal = () => {
  brollError.value = ''
  brollAnalysis.value = null
  brollWarnings.value = []
  brollFile.value = null
  brollContextHint.value = ''
  const songDuration = Math.max(1, Number(arollMedia.value?.duration) || 60)
  brollRangeStart.value = 0
  brollRangeEnd.value = Math.min(60, songDuration)
  brollMaxClips.value = 12
  brollMinClipDuration.value = 3
  brollMaxClipDuration.value = 6
  brollAppend.value = false
  brollDuration.value = brollRangeEnd.value - brollRangeStart.value
  brollAspectRatio.value =
    project.value?.resolution === '720p'
      ? '9:16'
      : project.value?.resolution === '1:1'
        ? '1:1'
        : '16:9'
  isBrollModalOpen.value = true
}

const closeBrollModal = () => {
  if (isGeneratingBroll.value) return
  isBrollModalOpen.value = false
}

const submitAutoBroll = async () => {
  if (!projectId.value || isGeneratingBroll.value) return

  if (!brollFile.value && brollContextHint.value.trim().length < 2) {
    brollError.value =
      'Unggah file audio/video atau isi judul lagu/suasana terlebih dahulu.'
    return
  }

  const songDuration = Math.max(1, Number(arollMedia.value?.duration) || 60)
  const rangeStart = clamp(Number(brollRangeStart.value) || 0, 0, songDuration)
  const rangeEnd = clamp(
    Number(brollRangeEnd.value) || songDuration,
    rangeStart + 2,
    songDuration,
  )

  if (rangeEnd - rangeStart < 2) {
    brollError.value = 'Rentang generate minimal 2 detik dan tidak melebihi durasi lagu.'
    return
  }

  isGeneratingBroll.value = true
  brollError.value = ''
  brollWarnings.value = []
  brollAnalysis.value = null

  const formData = new FormData()
  formData.append('contextHint', brollContextHint.value.trim())
  formData.append('aspectRatio', brollAspectRatio.value)
  formData.append('duration', String(songDuration))
  formData.append('rangeStart', String(rangeStart))
  formData.append('rangeEnd', String(rangeEnd))
  formData.append('maxClips', String(Math.round(brollMaxClips.value) || 12))
  formData.append('minClipDuration', String(brollMinClipDuration.value || 3))
  formData.append('maxClipDuration', String(brollMaxClipDuration.value || 6))
  formData.append('append', brollAppend.value ? 'true' : 'false')
  if (brollFile.value) {
    formData.append('file', brollFile.value)
  }

  try {
    const res = await api.generateAutoBroll(projectId.value, formData)
    brollAnalysis.value = res.analysis
    brollWarnings.value = res.warnings || []
    showToast('B-Roll AI berhasil disinkronkan ke track V2', 'success')
    await loadTimeline()
    await loadProjectDetail()
  } catch (err) {
    brollError.value = err?.message || 'Gagal membuat B-Roll AI.'
  } finally {
    isGeneratingBroll.value = false
  }
}

const handleGenerateNextRange = () => {
  const songDuration = Math.max(1, Number(arollMedia.value?.duration) || 60)
  const start = Math.min(Number(brollRangeEnd.value) || 0, songDuration)
  const end = Math.min(start + 60, songDuration)
  if (end - start < 2) {
    showToast('Tidak ada rentang lagu tersisa untuk di-generate', 'info')
    return
  }
  brollRangeStart.value = start
  brollRangeEnd.value = end
  brollAppend.value = true
  submitAutoBroll()
}

const {
  leftWidth,
  rightWidth,
  timelineHeight,
  leftCollapsed,
  rightCollapsed,
  setLeftWidth,
  setRightWidth,
  setTimelineHeight,
} = usePanelLayout()

const { canUndo, canRedo, record, takeUndo, takeRedo } = useTimelineHistory()

const resizeSnapshot = ref(null)

const onResizeStart = () => {
  resizeSnapshot.value = {
    left: leftWidth.value,
    right: rightWidth.value,
    timeline: timelineHeight.value,
  }
}

const onLeftResize = (dx) => {
  if (!resizeSnapshot.value) return
  setLeftWidth(resizeSnapshot.value.left + dx)
}

const onRightResize = (dx) => {
  if (!resizeSnapshot.value) return
  setRightWidth(resizeSnapshot.value.right - dx)
}

const onTimelineResize = (dx, dy) => {
  if (!resizeSnapshot.value) return
  setTimelineHeight(resizeSnapshot.value.timeline - dy)
}

const onResizeEnd = () => {
  resizeSnapshot.value = null
}

const selectClip = (clip, options = {}) => {
  const { resetPlayhead = true } = options
  selectedAudioClip.value = null
  selectedTextClip.value = null
  selectedClip.value = clip
  clipStart.value = clip.start_pos
  clipEnd.value = clip.end_pos
  regenKeyword.value = clip.b_roll?.search_query || clip.asset?.title || ''
  rightCollapsed.value = false
  if (resetPlayhead) {
    seekTimeline(clip.start_pos)
  }
}

const selectAudioClip = (clip) => {
  selectedClip.value = null
  selectedTextClip.value = null
  selectedAudioClip.value = clip
  rightCollapsed.value = false
}

const selectTextClip = (clip, options = {}) => {
  const { resetPlayhead = true } = options
  selectedClip.value = null
  selectedAudioClip.value = null
  selectedTextClip.value = clip
  rightCollapsed.value = false
  if (resetPlayhead && clip) {
    seekTimeline(clip.start)
  }
}

const syncSelectedTextClip = (id) => {
  const refreshed = textClips.value.find((clip) => clip.id === id)
  if (refreshed) {
    if (selectedTextClip.value?.id === id) {
      selectedTextClip.value = refreshed
    }
    return refreshed
  }
  if (selectedTextClip.value?.id === id) {
    selectedTextClip.value = null
  }
  return null
}

const handleAddText = () => {
  const start = clamp(currentTime.value, 0, Math.max(0, maxTimelineDuration.value - 0.5))
  const created = addTextClip(
    { text: 'Teks baru', start, duration: 3, ...textPresetStyle(DEFAULT_TEXT_PRESET) },
    api,
  )
  if (created) {
    selectTextClip(created)
    showToast('Klip teks ditambahkan', 'success')
  }
}

const handleTextPatch = ({ id, start, end }) => {
  if (!id) return
  updateTextClip(id, { start, end }, api)
  syncSelectedTextClip(id)
}

const handleTextSetting = (patch) => {
  const clip = selectedTextClip.value
  if (!clip || !patch) return
  updateTextClip(clip.id, patch, api)
  syncSelectedTextClip(clip.id)
}

const handleTextPosition = ({ id, x, y }) => {
  if (!id) return
  updateTextClip(id, { x, y }, api)
  syncSelectedTextClip(id)
}

const handleTextContent = ({ id, text }) => {
  if (!id) return
  updateTextClip(id, { text }, api)
  syncSelectedTextClip(id)
}

const handleAutoCaption = async () => {
  if (!projectId.value || isAutoCaptioning.value) return
  if (!arollMedia.value) {
    captionMessage.value =
      'Unggah A-Roll terlebih dahulu agar transkripsi lirik bisa dibuat.'
    return
  }
  isAutoCaptioning.value = true
  captionError.value = ''
  captionMessage.value = ''
  captionDrafts.value = []
  try {
    const projectLanguage = project.value?.ai_settings?.language || 'id'
    let segments = (project.value?.media_aroll?.[0]?.transcripts || [])
      .map((item) => ({
        start: Number(item.start_time),
        end: Number(item.end_time),
        text: String(item.text_content || '').trim(),
      }))
      .filter((item) => item.text)

    if (segments.length === 0 || captionLanguage.value !== projectLanguage) {
      const res = await api.transcribe(projectId.value, captionLanguage.value)
      segments = (res?.segments || [])
        .map((item) => ({
          start: Number(item.start),
          end: Number(item.end),
          text: String(item.text || '').trim(),
        }))
        .filter((item) => item.text)
      await loadProjectDetail()
    }

    if (segments.length === 0) {
      captionMessage.value =
        'Tidak ada lirik terdeteksi pada lagu ini. Tambahkan teks secara manual.'
      return
    }

    captionDrafts.value = segments.map((item, index) => ({
      id: `caption-${index}`,
      text: item.text,
      start: item.start,
      end: item.end,
    }))
    captionMessage.value = `${segments.length} baris lirik siap diterapkan. Edit teks bila perlu.`
  } catch (err) {
    captionError.value = err?.message || 'Gagal mengambil transkripsi lagu.'
  } finally {
    isAutoCaptioning.value = false
  }
}

const handleCaptionDraft = ({ index, text }) => {
  if (index == null || !captionDrafts.value[index]) return
  captionDrafts.value = captionDrafts.value.map((item, idx) =>
    idx === index ? { ...item, text } : item,
  )
}

const handleApplyCaptions = () => {
  const drafts = captionDrafts.value.filter((item) => String(item.text || '').trim())
  if (drafts.length === 0) {
    showToast('Tidak ada teks caption untuk diterapkan', 'info')
    return
  }
  const preset = resolveTextPreset(captionPreset.value)
  const created = addTextClips(
    drafts.map((item) => ({
      text: item.text.trim(),
      start: item.start,
      duration: Math.max(0.3, item.end - item.start),
      ...preset.style,
      preset: preset.key,
    })),
    api,
  )
  captionDrafts.value = []
  captionMessage.value = `${created.length} klip teks ditambahkan ke track T1.`
  showToast(`${created.length} klip caption ditambahkan`, 'success')
  if (created.length > 0) {
    selectTextClip(created[0], { resetPlayhead: false })
  }
}

const selectedBrollFade = computed(() =>
  selectedClip.value
    ? getBrollFade(selectedClip.value.edl_id)
    : { fadeIn: 0, fadeOut: 0 },
)

const syncSelectedAudioClip = (id) => {
  const refreshed = audioClips.value.find((clip) => clip.id === id)
  if (refreshed && selectedAudioClip.value?.id === id) {
    selectedAudioClip.value = refreshed
  }
}

const handleAudioClipPatch = (patch) => {
  if (!patch?.id) return
  updateAudioClip(patch.id, patch, api)
  syncSelectedAudioClip(patch.id)
  refreshTransport()
}

const handleAudioClipFade = ({ id, fadeIn, fadeOut }) => {
  if (!id) return
  updateAudioClip(id, { fadeIn, fadeOut }, api)
  syncSelectedAudioClip(id)
  refreshTransport()
}

const handleAudioSetting = (patch) => {
  const clip = selectedAudioClip.value
  if (!clip) return
  updateAudioClip(clip.id, patch, api)
  syncSelectedAudioClip(clip.id)
  refreshTransport()
}

const handleBrollFade = (key, value) => {
  const clip = selectedClip.value
  if (!clip) return
  setBrollFade(clip.edl_id, key, value, api)
  refreshTransport()
}

const handlePatchClip = async (silent = false) => {
  if (!selectedClip.value || !projectId.value) return
  const before = {
    start_pos: selectedClip.value.start_pos,
    end_pos: selectedClip.value.end_pos,
  }
  isPatchingClip.value = true
  try {
    const res = await api.patchTimeline(projectId.value, selectedClip.value.edl_id, {
      start_pos: parseFloat(clipStart.value),
      end_pos: parseFloat(clipEnd.value),
    })
    const item = res.timeline_item
    record({
      edlId: item.edl_id,
      before,
      after: { start_pos: item.start_pos, end_pos: item.end_pos },
    })
    if (!silent) {
      showToast('Posisi klip diperbarui', 'success')
    }
    selectedClip.value = item
    clipStart.value = item.start_pos
    clipEnd.value = item.end_pos
    await loadTimeline()
  } catch {
    // handled by api
  } finally {
    isPatchingClip.value = false
  }
}

const handleClipRangePatch = async ({ edlId, start, end }) => {
  if (!projectId.value) return
  const clip = timeline.value.find((item) => item.edl_id === edlId)
  if (!clip) return
  const before = { start_pos: clip.start_pos, end_pos: clip.end_pos }
  try {
    const res = await api.patchTimeline(projectId.value, edlId, {
      start_pos: start,
      end_pos: end,
    })
    const item = res.timeline_item
    record({
      edlId: item.edl_id,
      before,
      after: { start_pos: item.start_pos, end_pos: item.end_pos },
    })
    if (selectedClip.value?.edl_id === edlId) {
      selectedClip.value = item
      clipStart.value = item.start_pos
      clipEnd.value = item.end_pos
    }
    await loadTimeline()
  } catch {
    await loadTimeline()
  }
}

const applyHistoryEntry = async (entry, target) => {
  if (!projectId.value || !entry) return
  isPatchingClip.value = true
  try {
    await api.patchTimeline(projectId.value, entry.edlId, target)
    await loadTimeline()
  } catch {
    await loadTimeline()
  } finally {
    isPatchingClip.value = false
  }
}

const handleUndo = async () => {
  const entry = takeUndo()
  if (!entry) return
  await applyHistoryEntry(entry, entry.before)
}

const handleRedo = async () => {
  const entry = takeRedo()
  if (!entry) return
  await applyHistoryEntry(entry, entry.after)
}

const isSaving = ref(false)
const isSaved = ref(false)

const handleSave = async () => {
  if (!projectId.value) return
  isSaving.value = true
  try {
    const pending =
      selectedClip.value &&
      (Math.abs(Number(clipStart.value) - selectedClip.value.start_pos) > 0.001 ||
        Math.abs(Number(clipEnd.value) - selectedClip.value.end_pos) > 0.001)

    if (pending) {
      await handlePatchClip(true)
    }
    flushEditorState(api)
    isSaved.value = true
    showToast('Perubahan tersimpan', 'success')
    setTimeout(() => {
      isSaved.value = false
    }, 2500)
  } finally {
    isSaving.value = false
  }
}

const handleRenameProject = async (name) => {
  if (!projectId.value) return
  try {
    const res = await api.updateProjectName(projectId.value, name)
    if (project.value) {
      project.value.project_name = res.project?.project_name || name
    }
    showToast('Nama proyek diperbarui', 'success')
  } catch {
    // handled by api
  }
}

const handleRegenerateClip = async () => {
  if (!selectedClip.value) return
  isRegenerating.value = true
  try {
    const res = await api.regenerateTimeline(
      selectedClip.value.edl_id,
      regenKeyword.value.trim() || undefined,
    )
    showToast('Klip B-Roll diperbarui', 'success')
    selectedClip.value = res.timeline_item
    clipStart.value = res.timeline_item.start_pos
    clipEnd.value = res.timeline_item.end_pos
    await loadTimeline()
  } catch {
    // handled by api
  } finally {
    isRegenerating.value = false
  }
}

const handleDeleteSelection = async (edlId) => {
  if (selectedTextClip.value) {
    if (!window.confirm('Hapus klip teks ini dari timeline?')) return
    const id = selectedTextClip.value.id
    deleteTextClip(id, api)
    selectedTextClip.value = null
    showToast('Klip teks dihapus', 'success')
    return
  }
  if (selectedAudioClip.value) {
    if (!window.confirm('Hapus klip audio ini dari timeline?')) return
    const id = selectedAudioClip.value.id
    deleteAudioClip(id, api)
    selectedAudioClip.value = null
    refreshTransport()
    showToast('Klip audio dihapus', 'success')
    return
  }
  await handleDeleteClip(edlId)
}

const handleDeleteClip = async (edlId) => {
  const targetId = edlId || selectedClip.value?.edl_id
  if (!targetId) return
  if (!window.confirm('Hapus klip ini dari timeline?')) return
  try {
    await api.deleteTimeline(targetId)
    showToast('Klip dihapus', 'success')
    if (selectedClip.value?.edl_id === targetId) {
      selectedClip.value = null
    }
    await loadTimeline()
  } catch {
    // handled by api
  }
}

const handleSplitSelection = () => {
  if (selectedTextClip.value) {
    const clip = selectedTextClip.value
    const at = currentTime.value
    if (at <= clip.start + 0.2 || at >= clip.end - 0.2) {
      showToast('Letakkan playhead di dalam klip teks yang dipilih', 'info')
      return
    }
    const right = splitTextClip(clip.id, at, api)
    if (right) {
      selectTextClip(right, { resetPlayhead: false })
      showToast('Klip teks dibagi di playhead', 'success')
    }
    return
  }
  if (selectedAudioClip.value) {
    const clip = selectedAudioClip.value
    const at = currentTime.value
    if (at <= clip.start + 0.2 || at >= clip.end - 0.2) {
      showToast('Letakkan playhead di dalam klip audio yang dipilih', 'info')
      return
    }
    const right = splitAudioClip(clip.id, at, api)
    if (right) {
      selectedAudioClip.value = right
      refreshTransport()
      showToast('Klip audio dibagi di playhead', 'success')
    }
    return
  }
  handleSplitClip()
}

const handleSplitClip = async () => {
  const clip = selectedClip.value
  if (!clip || !projectId.value) return
  const at = currentTime.value
  if (at <= clip.start_pos + 0.15 || at >= clip.end_pos - 0.15) {
    showToast('Letakkan playhead di dalam klip yang dipilih', 'info')
    return
  }

  if (!clip.asset_id && !clip.b_roll?.source_url) {
    showToast('Sumber klip tidak tersedia untuk dibagi', 'info')
    return
  }

  const before = { start_pos: clip.start_pos, end_pos: clip.end_pos }
  const originalEnd = clip.end_pos
  isPatchingClip.value = true
  try {
    await api.patchTimeline(projectId.value, clip.edl_id, {
      start_pos: clip.start_pos,
      end_pos: at,
    })

    const payload = {
      source: clip.asset_id ? 'internal' : 'external',
      start_pos: at,
      end_pos: originalEnd,
      track_layer: clip.track_layer || 'V2',
    }
    if (clip.asset_id) {
      payload.asset_id = clip.asset_id
    } else {
      payload.provider = clip.b_roll?.provider || 'pexels'
      payload.preview_url = clip.b_roll?.source_url
      payload.q = clip.b_roll?.search_query || 'b-roll'
    }

    await api.addTimelineFromSearch(projectId.value, payload)
    showToast('Klip dibagi di playhead', 'success')
    await loadTimeline()
  } catch {
    try {
      await api.patchTimeline(projectId.value, clip.edl_id, before)
    } catch {
      // ignore rollback failure
    }
    await loadTimeline()
  } finally {
    isPatchingClip.value = false
  }
}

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
  } catch {
    // handled by api
  } finally {
    isSearching.value = false
  }
}

const normalizeIncoming = (item) => {
  if (item?.kind) return item
  if (item?.asset_id || item?.source === 'internal') {
    return {
      kind: 'internal',
      asset_id: item.asset_id || item.id,
      title: item.title,
    }
  }
  return {
    kind: 'external',
    provider: item.provider || 'pexels',
    external_id: item.id !== undefined ? String(item.id) : undefined,
    preview_url: item.preview_url || item.thumbnail_url,
    q: searchQuery.value || item.title,
    title: item.title,
  }
}

const addNormalizedItem = async (incoming, startPos) => {
  if (!projectId.value) return
  const item = normalizeIncoming(incoming)
  if (item.kind === 'external' && !item.preview_url) {
    showToast('Klip tidak memiliki URL pratinjau', 'error')
    return
  }
  addingClipId.value = item.asset_id || item.external_id || item.preview_url
  try {
    const payload = {
      source: item.kind,
      start_pos: startPos,
      track_layer: 'V2',
    }
    if (item.kind === 'external') {
      payload.provider = item.provider || 'pexels'
      payload.preview_url = item.preview_url
      payload.q = item.q || searchQuery.value || item.title
      if (item.external_id !== undefined) {
        payload.external_id = String(item.external_id)
      }
    } else {
      payload.asset_id = item.asset_id
    }
    if (item.end !== undefined) {
      payload.end_pos = item.end
    }

    await api.addTimelineFromSearch(projectId.value, payload)
    showToast('Klip ditambahkan ke timeline', 'success')
    await loadTimeline()
  } catch {
    // handled by api
  } finally {
    addingClipId.value = null
  }
}

const lastClipEnd = () => {
  const lastClip = [...timeline.value].sort((a, b) => b.end_pos - a.end_pos)[0]
  return lastClip ? lastClip.end_pos : 0
}

const handleAddItem = async (item) => {
  await addNormalizedItem(item, lastClipEnd())
}

const handleAddInternalToTimeline = async (asset) => {
  await addNormalizedItem(
    { kind: 'internal', asset_id: asset.asset_id, title: asset.title },
    lastClipEnd(),
  )
}

const handleDropAsset = async ({ payload, time }) => {
  await addNormalizedItem(payload, clamp(time, 0, maxTimelineDuration.value - 0.5))
}

const handleSearchAlternatives = async () => {
  const keyword = regenKeyword.value.trim()
  if (keyword.length < 2) {
    showToast('Masukkan minimal 2 karakter pencarian', 'info')
    return
  }
  isSearchingAlternatives.value = true
  try {
    const res = await api.searchBroll({
      q: keyword,
      source: 'external',
      per_page: 4,
    })
    alternativeResults.value = res.results || []
  } catch {
    // handled by api
  } finally {
    isSearchingAlternatives.value = false
  }
}

const handleUseAlternative = (item) => {
  regenKeyword.value = item.title || regenKeyword.value
  alternativeResults.value = []
  handleRegenerateClip()
}

const openExportDialog = () => {
  isExportDialogOpen.value = true
}

const handleExportTimeline = async (format = 'xml') => {
  if (!projectId.value) return
  try {
    const blob = await api.exportTimeline(projectId.value, format)
    const url = window.URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${project.value?.project_name || 'timeline'}.${format}`
    document.body.appendChild(a)
    a.click()
    window.URL.revokeObjectURL(url)
    document.body.removeChild(a)
    showToast(`File ${String(format).toUpperCase()} diunduh`, 'success')
  } catch {
    // handled by api
  }
}

const assetPanelRef = ref(null)

const handleGlobalKeydown = (event) => {
  if (isBrollModalOpen.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeBrollModal()
    }
    return
  }

  const tag = document.activeElement?.tagName
  const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'

  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !isInput) {
    event.preventDefault()
    if (event.shiftKey) {
      handleRedo()
    } else {
      handleUndo()
    }
    return
  }

  if (event.code === 'Space' && !isInput) {
    event.preventDefault()
    togglePlay()
    return
  }

  if (event.key === '/' && !isInput) {
    event.preventDefault()
    activeTab.value = 'search'
    setTimeout(() => {
      assetPanelRef.value?.focusSearch()
    }, 50)
    return
  }

  if (
    (event.key === 's' || event.key === 'S') &&
    !isInput &&
    (selectedClip.value || selectedAudioClip.value || selectedTextClip.value)
  ) {
    event.preventDefault()
    handleSplitSelection()
    return
  }

  if (
    (event.key === 'Delete' || event.key === 'Backspace') &&
    !isInput &&
    (selectedClip.value || selectedAudioClip.value || selectedTextClip.value)
  ) {
    event.preventDefault()
    handleDeleteSelection(selectedClip.value?.edl_id)
    return
  }

  if (event.key === 'Escape') {
    selectedClip.value = null
    selectedAudioClip.value = null
    selectedTextClip.value = null
  }
}

onMounted(async () => {
  window.addEventListener('keydown', handleGlobalKeydown)

  if (!projectId.value) {
    try {
      const res = await api.getProjects()
      if (res.projects?.length > 0) {
        router.replace(`/workspace/${res.projects[0].project_id}`)
        return
      }
      router.replace('/dashboard')
      return
    } catch {
      router.replace('/dashboard')
      return
    }
  }

  await loadProjectDetail()
  await loadTimeline()
  await loadInternalAssets()
  await loadEditorState(projectId.value, arollMedia.value, api, arollStreamUrl.value)
  syncMedia(arollMedia.value, arollStreamUrl.value)
  syncBroll()

  if (
    pipelineStatus.value?.status === 'running' ||
    pipelineStatus.value?.status === 'processing'
  ) {
    startPolling()
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleGlobalKeydown)
  stopPolling()
  disposeTransport()
  audioGraph.dispose()
})
</script>

<template>
  <div class="flex h-screen w-full flex-col overflow-hidden bg-deep font-sans text-sm text-ink select-none">
    <input
      ref="fileInput"
      type="file"
      accept="video/*,audio/*"
      class="hidden"
      @change="handleFileChange"
    />

    <TopBar
      :project-name="project?.project_name || ''"
      :resolution="formatResolution(project?.resolution)"
      :can-undo="canUndo"
      :can-redo="canRedo"
      :is-saving="isSaving"
      :is-saved="isSaved"
      :is-uploading="isUploading"
      :pipeline-steps="pipelineSteps"
      :left-collapsed="leftCollapsed"
      :right-collapsed="rightCollapsed"
      @back="router.push('/dashboard')"
      @rename="handleRenameProject"
      @undo="handleUndo"
      @redo="handleRedo"
      @save="handleSave"
      @export="openExportDialog"
      @upload-aroll="triggerUploadARoll"
      @open-ai="openBrollModal"
      @toggle-left="leftCollapsed = !leftCollapsed"
      @toggle-right="rightCollapsed = !rightCollapsed"
    />

    <div
      v-if="pipelineStatus.status === 'failed'"
      class="flex shrink-0 items-center justify-between gap-3 border-b border-signal/50 bg-signal/10 px-4 py-2 text-xs"
      role="alert"
    >
      <div class="flex min-w-0 items-center gap-2">
        <CircleAlert class="h-4 w-4 shrink-0 text-signal" />
        <span class="shrink-0 font-semibold text-signal">Gagal memproses media:</span>
        <span class="truncate text-mist">
          {{ pipelineStatus.error_message || 'Terjadi kesalahan pemrosesan otomatis.' }}
        </span>
      </div>
      <button
        type="button"
        class="shrink-0 font-medium text-signal underline hover:brightness-125"
        @click="triggerUploadARoll"
      >
        Unggah ulang A-Roll
      </button>
    </div>

    <div class="flex min-h-0 flex-1 flex-col">
      <div class="flex min-h-0 flex-1">
        <div
          v-if="!leftCollapsed"
          class="min-h-0 shrink-0 overflow-hidden"
          :style="{ width: `${leftWidth}px` }"
        >
          <AssetPanel
            ref="assetPanelRef"
            :active-tab="activeTab"
            :search-query="searchQuery"
            :search-source="searchSource"
            :is-searching="isSearching"
            :search-results="searchResults"
            :search-warnings="searchWarnings"
            :ai-clips="aiClips"
            :internal-assets="internalAssets"
            :is-loading-internal="isLoadingInternal"
            :adding-clip-id="addingClipId"
            :aroll-media="arollMedia"
            :selected-clip="selectedClip"
            :is-generating-broll="isGeneratingBroll"
            :text-clips="textClips"
            :selected-text-clip="selectedTextClip"
            :is-auto-captioning="isAutoCaptioning"
            :caption-drafts="captionDrafts"
            :caption-language="captionLanguage"
            :caption-preset="captionPreset"
            :caption-message="captionMessage"
            :caption-error="captionError"
            @update:activeTab="activeTab = $event"
            @update:searchQuery="searchQuery = $event"
            @update:searchSource="searchSource = $event"
            @search="handleSearchBroll"
            @add-item="handleAddItem"
            @add-internal="handleAddInternalToTimeline"
            @refresh-internal="loadInternalAssets"
            @open-ai="openBrollModal"
            @select-clip="selectClip"
            @upload-aroll="triggerUploadARoll"
            @add-text="handleAddText"
            @auto-caption="handleAutoCaption"
            @apply-captions="handleApplyCaptions"
            @update:captionLanguage="captionLanguage = $event"
            @update:captionPreset="captionPreset = $event"
            @update:captionDraft="handleCaptionDraft"
            @select-text="selectTextClip"
          />
        </div>

        <PanelResizer
          v-if="!leftCollapsed"
          orientation="vertical"
          label="Ubah lebar panel aset"
          @start="onResizeStart"
          @move="onLeftResize"
          @end="onResizeEnd"
        />

        <div class="flex min-w-0 flex-1 flex-col">
          <div class="min-h-0 flex-1">
            <PreviewPlayer
              ref="previewPlayerRef"
              :aroll-stream-url="arollStreamUrl"
              :is-audio-aroll="isAudioARoll"
              :aroll-media="arollMedia"
              :active-broll="activeBroll"
              :video-opacity="videoOpacity"
              :is-playing="isPlaying"
              :current-time="currentTime"
              :duration="maxTimelineDuration"
              :aspect-ratio="aspectRatio"
              :is-uploading="isUploading"
              :text-clips="textClips"
              :selected-text-clip="selectedTextClip"
              @update:aspectRatio="aspectRatio = $event"
              @toggle-play="togglePlay"
              @rewind="rewindTimeline"
              @upload-aroll="triggerUploadARoll"
              @select-text="selectTextClip"
              @update:textPosition="handleTextPosition"
              @update:textContent="handleTextContent"
            />
          </div>
        </div>

        <PanelResizer
          v-if="!rightCollapsed"
          orientation="vertical"
          label="Ubah lebar panel properti"
          @start="onResizeStart"
          @move="onRightResize"
          @end="onResizeEnd"
        />

        <div
          v-if="!rightCollapsed"
          class="min-h-0 shrink-0 overflow-hidden"
          :style="{ width: `${rightWidth}px` }"
        >
          <PropertiesPanel
            :selected-clip="selectedClip"
            :selected-audio-clip="selectedAudioClip"
            :selected-text-clip="selectedTextClip"
            :broll-fade="selectedBrollFade"
            :clip-start="clipStart"
            :clip-end="clipEnd"
            :is-patching-clip="isPatchingClip"
            :is-regenerating="isRegenerating"
            :regen-keyword="regenKeyword"
            :alternative-results="alternativeResults"
            :is-searching-alternatives="isSearchingAlternatives"
            @update:clipStart="clipStart = $event"
            @update:clipEnd="clipEnd = $event"
            @update:regenKeyword="regenKeyword = $event"
            @patch="handlePatchClip()"
            @regenerate="handleRegenerateClip"
            @delete="handleDeleteSelection(selectedClip?.edl_id)"
            @search-alternatives="handleSearchAlternatives"
            @use-alternative="handleUseAlternative"
            @update:brollFade="handleBrollFade($event.key, $event.value)"
            @update:audioSetting="handleAudioSetting($event)"
            @split-audio="handleSplitSelection"
            @delete-audio="handleDeleteSelection()"
            @update:textSetting="handleTextSetting"
            @split-text="handleSplitSelection"
            @delete-text="handleDeleteSelection()"
          />
        </div>
      </div>

      <PanelResizer
        orientation="horizontal"
        label="Ubah tinggi timeline"
        @start="onResizeStart"
        @move="onTimelineResize"
        @end="onResizeEnd"
      />

      <div
        class="min-h-0 shrink-0 overflow-hidden"
        :style="{ height: `${timelineHeight}px` }"
      >
        <Timeline
          :timeline="timeline"
          :selected-clip="selectedClip"
          :audio-clips="audioClips"
          :selected-audio-clip="selectedAudioClip"
          :text-clips="textClips"
          :selected-text-clip="selectedTextClip"
          :max-duration="maxTimelineDuration"
          :current-time="currentTime"
          :aroll-media="arollMedia"
          :is-dragging-over="isDraggingOver"
          :is-playing="isPlaying"
          @select-clip="selectClip"
          @select-audio="selectAudioClip"
          @select-text="selectTextClip"
          @seek="seekTimeline"
          @patch-clip="handleClipRangePatch"
          @patch-audio="handleAudioClipPatch"
          @patch-text="handleTextPatch"
          @audio-fade="handleAudioClipFade"
          @drop-asset="handleDropAsset"
          @drop-files="handleDrop"
          @drag-over="isDraggingOver = $event"
          @upload-aroll="triggerUploadARoll"
          @split="handleSplitSelection"
          @delete="handleDeleteSelection(selectedClip?.edl_id)"
          @refresh="loadTimeline"
        />
      </div>
    </div>

    <BrollModal
      :open="isBrollModalOpen"
      :is-generating="isGeneratingBroll"
      :error="brollError"
      :warnings="brollWarnings"
      :analysis="brollAnalysis"
      :aspect-ratio="brollAspectRatio"
      :duration="brollDuration"
      :context-hint="brollContextHint"
      :file="brollFile"
      :range-start="brollRangeStart"
      :range-end="brollRangeEnd"
      :song-duration="Math.max(1, Number(arollMedia?.duration) || 60)"
      :max-clips="brollMaxClips"
      :min-clip-duration="brollMinClipDuration"
      :max-clip-duration="brollMaxClipDuration"
      @close="closeBrollModal"
      @submit="submitAutoBroll"
      @generate-next="handleGenerateNextRange"
      @update:aspectRatio="brollAspectRatio = $event"
      @update:duration="brollDuration = $event"
      @update:contextHint="brollContextHint = $event"
      @update:rangeStart="brollRangeStart = $event"
      @update:rangeEnd="brollRangeEnd = $event"
      @update:maxClips="brollMaxClips = $event"
      @update:minClipDuration="brollMinClipDuration = $event"
      @update:maxClipDuration="brollMaxClipDuration = $event"
      @file-selected="brollFile = $event"
      @clear-file="brollFile = null"
    />

    <ExportDialog
      :open="isExportDialogOpen"
      :project-id="projectId"
      :project-name="project?.project_name || ''"
      @close="isExportDialogOpen = false"
      @export-timeline="handleExportTimeline"
    />
  </div>
</template>
