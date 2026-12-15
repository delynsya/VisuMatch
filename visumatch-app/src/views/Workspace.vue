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
import AutoSubtitleDialog from '../components/workspace/AutoSubtitleDialog.vue'
import WorkspaceOnboarding from '../components/workspace/WorkspaceOnboarding.vue'
import ExportDialog from '../components/workspace/ExportDialog.vue'
import PanelResizer from '../components/workspace/PanelResizer.vue'
import { usePanelLayout } from '../composables/usePanelLayout'
import { useTimelineHistory } from '../composables/useTimelineHistory'
import { useAudioGraph } from '../composables/useAudioGraph'
import { useTransport } from '../composables/useTransport'
import { useEditorState } from '../composables/useEditorState'
import { useSettingsModal } from '../composables/useSettingsModal'
import { useAuth } from '../stores/auth'
import {
  formatResolution,
  isAudioFileName,
  needsBrollStreamUrl,
  registerBrollStreamUrl,
  resolveClipPreviewUrl,
} from '../utils/media'
import { clamp } from '../utils/time'
import { DEFAULT_TEXT_PRESET, textPresetStyle } from '../utils/textOverlay'
import { prepareCuesForTimeline } from '../utils/subtitleTiming'
import {
  audioWindowsFingerprint,
  buildAudioWindows,
  defaultRangeForWindows,
  findOverlappingWindows,
  usedAudioSpan,
} from '../utils/audioWindows'
import {
  buildClipSnapshot,
  isSupportedSubtitleSession,
  normalizeAudioWindows,
  planSubtitleAdjustment,
  shouldShowAudioChangedBanner as shouldShowAudioChanged,
  timelineCueToSourceRange,
} from '../utils/subtitleSessions'
import {
  MAX_TRANSITION_DURATION,
  MIN_TRANSITION_DURATION,
  resolveTransitionPreset,
} from '../utils/transitions'
import { buildThemeSession, reusableTheme } from '../utils/brollTheme'

const route = useRoute()
const router = useRouter()
const auth = useAuth()
const currentUserId = computed(() => auth.user.value?.user_id || null)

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

const userClips = ref([])
const isLoadingUserClips = ref(false)
const isUploadingUserClip = ref(false)
const userClipQuota = ref(null)

const selectedClip = ref(null)
const clipStart = ref(0)
const clipEnd = ref(5)
const isPatchingClip = ref(false)
const isRegenerating = ref(false)
const regenKeyword = ref('')

const arollMedia = computed(() => project.value?.media_aroll?.[0] || null)
const selectedAudioClip = ref(null)
const selectedTextClip = ref(null)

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
const isAutoSubtitleOpen = ref(false)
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
// B6: "complete" fills every segment (theme fallback when needed); "precision"
// leaves a segment empty instead of showing a mismatched clip.
const brollMode = ref('complete')
// When true the next generate asks for a brand-new global theme instead of
// reusing the one stored for this audio window.
const brollForceNewTheme = ref(false)
const brollAppend = ref(false)
const brollAnalysis = ref(null)
const brollWarnings = ref([])
const brollError = ref('')
const brollConflict = ref('')
const brollUndoToken = ref(null)
const isUndoingBroll = ref(false)
const brollProgress = ref(0)
const brollStage = ref('')
const brollJobId = ref(null)
const brollRangeTruncated = ref(false)
const audioAnalysis = ref(null)
let brollPollTimer = null
let brollRequestToken = 0

const SEARCH_SOURCE_KEY = 'visumatch_search_source'
const SEARCH_SOURCES = ['all', 'pixabay', 'wikimedia', 'internet_archive', 'internal']
const storedSearchSource = (() => {
  try {
    const value = sessionStorage.getItem(SEARCH_SOURCE_KEY)
    return SEARCH_SOURCES.includes(value) ? value : 'all'
  } catch {
    return 'all'
  }
})()

const searchQuery = ref('')
const searchSource = ref(storedSearchSource)
const isSearching = ref(false)
const searchResults = ref([])
const searchWarnings = ref([])
const searchMessage = ref('')
const searchSuggestions = ref([])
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
  tracks,
  clipSettings,
  load: loadEditorState,
  syncMedia,
  updateAudioClip,
  splitAudioClip,
  trimAudioClipFront,
  trimAudioClipBack,
  deleteAudioClip,
  addTextClip,
  updateTextClip,
  splitTextClip,
  trimTextClipFront,
  trimTextClipBack,
  deleteTextClip,
  setBrollFade,
  getBrollFade,
  transitions,
  getTransition,
  setTransition,
  removeTransition,
  addTrack,
  updateTrack,
  removeTrack,
  ensureVideoTracks,
  getClipSettings,
  setClipSettings,
  copyClipSettings,
  brollSession,
  subtitleSession,
  brollTheme,
  dismissedAudioFingerprint,
  setBrollSession,
  setBrollTheme,
  setSubtitleSession,
  setDismissedAudioFingerprint,
  flush: flushEditorState,
} = useEditorState()

const previewPlayerRef = ref(null)
const audioGraph = useAudioGraph()
const settingsModal = useSettingsModal()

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

const visibleVideoTracks = computed(() =>
  (tracks.value || [])
    .filter((track) => track.kind === 'video' && !track.hidden)
    .sort((a, b) => a.order - b.order),
)

// Audio windows = the parts of the song still used on the timeline. Generate
// and (later) subtitles map source-time content through these windows.
const generateAudioWindows = computed(() =>
  buildAudioWindows(audioClips.value, arollMedia.value?.media_id ?? null),
)
const generateWindowSpan = computed(() => usedAudioSpan(generateAudioWindows.value))
const generateWindowsOverlap = computed(() =>
  findOverlappingWindows(generateAudioWindows.value),
)
const hasAudioClips = computed(() => (audioClips.value || []).length > 0)
const showWorkspaceOnboarding = computed(
  () => hasAudioClips.value && aiClips.value.length === 0 && textClips.value.length === 0,
)
const showPipelineStatus = computed(() => pipelineStatus.value.status !== 'idle')

// Fingerprint of the current audio arrangement (trim/split/move only; volume,
// fade and mute are not part of the windows). Used to detect "the song changed
// since the last generate/subtitle".
const currentAudioFingerprint = computed(() =>
  audioWindowsFingerprint(generateAudioWindows.value),
)
// Reuse the stored global theme only for the exact same audio arrangement, and
// only when the user has not asked for a new theme.
const reusableBrollTheme = computed(() =>
  reusableTheme(brollTheme.value, currentAudioFingerprint.value, {
    forceNew: brollForceNewTheme.value,
  }),
)
// No automatic action: the banner is purely informational until the user picks
// an action. Hidden when there is no session (old projects) or when the user
// dismissed this exact arrangement.
const showAudioChangedBanner = computed(() =>
  shouldShowAudioChanged({
    sessions: [brollSession.value, subtitleSession.value],
    currentFingerprint: currentAudioFingerprint.value,
    dismissedFingerprint: dismissedAudioFingerprint.value,
  }),
)
const subtitleAdjustUndo = ref(null)

const activeVideoLayers = computed(() => {
  const time = currentTime.value
  const layers = []
  for (const track of visibleVideoTracks.value) {
    const clips = timeline.value
      .filter((clip) => (clip.track_layer || 'V1') === track.id)
      .sort((a, b) => a.start_pos - b.start_pos)
    for (let index = 0; index < clips.length; index += 1) {
      const clip = clips[index]
      const previous = index > 0 ? clips[index - 1] : null
      const transition = getTransition(clip.edl_id)
      const adjacent =
        previous && Math.abs(previous.end_pos - clip.start_pos) < 0.02
      const maxTransition = previous
        ? Math.min(
            (previous.end_pos - previous.start_pos) / 2,
            (clip.end_pos - clip.start_pos) / 2,
          )
        : 0
      const duration = transition
        ? Math.min(transition.duration || 0, maxTransition)
        : 0

      if (
        transition &&
        adjacent &&
        duration > 0 &&
        time >= clip.start_pos - 0.001 &&
        time < clip.start_pos + duration
      ) {
        const progress = clamp((time - clip.start_pos) / duration, 0, 1)
        const previousSrc = resolveClipPreviewUrl(previous)
        if (previousSrc) {
          layers.push({
            clip: previous,
            track,
            src: previousSrc,
            settings: getClipSettings(previous.edl_id),
            transition: {
              type: transition.type,
              role: 'outgoing',
              progress,
              duration,
            },
          })
        }
        const src = resolveClipPreviewUrl(clip)
        if (src) {
          layers.push({
            clip,
            track,
            src,
            settings: getClipSettings(clip.edl_id),
            transition: {
              type: transition.type,
              role: 'incoming',
              progress,
              duration,
            },
          })
        }
        continue
      }

      if (time < clip.start_pos - 0.001 || time >= clip.end_pos - 0.001) continue
      const src = resolveClipPreviewUrl(clip)
      if (!src) continue
      layers.push({
        clip,
        track,
        src,
        settings: getClipSettings(clip.edl_id),
      })
    }
  }
  return layers
})

const selectedClipSettings = computed(() =>
  selectedClip.value ? getClipSettings(selectedClip.value.edl_id) : null,
)

const transitionContextFor = (clip) => {
  if (!clip) return null
  const trackId = clip.track_layer || 'V1'
  const clips = timeline.value
    .filter((item) => (item.track_layer || 'V1') === trackId)
    .sort((a, b) => a.start_pos - b.start_pos)
  const index = clips.findIndex((item) => item.edl_id === clip.edl_id)
  if (index <= 0) return null
  const previous = clips[index - 1]
  if (Math.abs(previous.end_pos - clip.start_pos) > 0.02) return null
  const previousLength = previous.end_pos - previous.start_pos
  const clipLength = clip.end_pos - clip.start_pos
  const maxDuration = Math.min(
    MAX_TRANSITION_DURATION,
    Math.min(previousLength, clipLength) / 2,
  )
  if (maxDuration < MIN_TRANSITION_DURATION) return null
  return { previous, maxDuration: Math.round(maxDuration * 100) / 100 }
}

const selectedTransitionContext = computed(() =>
  selectedClip.value ? transitionContextFor(selectedClip.value) : null,
)

const selectedTransition = computed(() =>
  selectedClip.value ? getTransition(selectedClip.value.edl_id) : null,
)

const selectedTransitionMax = computed(
  () => selectedTransitionContext.value?.maxDuration || MAX_TRANSITION_DURATION,
)

const handleApplyTransition = ({ edlId, type, fromDrop = false } = {}) => {
  const clip = edlId
    ? timeline.value.find((item) => item.edl_id === edlId)
    : fromDrop
      ? null
      : selectedClip.value
  if (!clip) {
    showToast(
      fromDrop
        ? 'Letakkan transisi tepat di batas dua klip yang bersebelahan'
        : 'Pilih klip terlebih dahulu untuk menambahkan transisi',
      'info',
    )
    return
  }
  const context = transitionContextFor(clip)
  if (!context) {
    showToast(
      'Transisi hanya bisa diletakkan di batas dua klip yang bersebelahan di track yang sama',
      'info',
    )
    return
  }
  const preset = resolveTransitionPreset(type)
  const existing = getTransition(clip.edl_id)
  const duration = Math.min(
    context.maxDuration,
    existing?.duration || Math.min(0.5, context.maxDuration),
  )
  const applied = setTransition(
    clip.edl_id,
    { type: preset.key, duration },
    api,
  )
  if (!applied) {
    showToast('Jenis transisi tidak dikenal', 'error')
    return
  }
  selectClip(clip, { resetPlayhead: false })
  showToast(`Transisi ${preset.label} diterapkan di awal klip`, 'success')
}

const handleTransitionDuration = (value) => {
  const clip = selectedClip.value
  if (!clip) return
  const context = transitionContextFor(clip)
  if (!context) return
  const duration = clamp(
    Number(value) || MIN_TRANSITION_DURATION,
    MIN_TRANSITION_DURATION,
    context.maxDuration,
  )
  setTransition(clip.edl_id, { duration }, api)
  refreshTransport()
}

const handleRemoveTransition = () => {
  const clip = selectedClip.value
  if (!clip) return
  removeTransition(clip.edl_id, api)
  refreshTransport()
  showToast('Transisi dihapus', 'success')
}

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

const hydrateBrollStreamUrls = async (items) => {
  const ids = [
    ...new Set(
      (items || [])
        .map((clip) => clip.b_roll)
        .filter(
          (broll) =>
            broll?.b_roll_id &&
            (broll.preview_path || broll.storage_path) &&
            needsBrollStreamUrl(broll.b_roll_id),
        )
        .map((broll) => broll.b_roll_id),
    ),
  ]
  if (!ids.length) return
  await Promise.allSettled(
    ids.map(async (brollId) => {
      try {
        const res = await api.getBrollStreamToken(brollId)
        if (res?.url) {
          registerBrollStreamUrl(brollId, res.url, Date.parse(res.expires_at))
        }
      } catch {
        // Preview falls back to the remote source URL when a token fails.
      }
    }),
  )
}

const loadTimeline = async () => {
  if (!projectId.value) return
  try {
    const res = await api.getTimeline(projectId.value)
    timeline.value = res.timeline || []
    await hydrateBrollStreamUrls(timeline.value)
    // New array identity re-renders previews with the freshly cached URLs.
    timeline.value = [...timeline.value]
    ensureVideoTracks(
      timeline.value.map((clip) => clip.track_layer || 'V1'),
      api,
    )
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

const loadUserClips = async () => {
  if (!projectId.value) return
  isLoadingUserClips.value = true
  try {
    const res = await api.getUserClips(projectId.value)
    userClips.value = res.clips || []
    userClipQuota.value = res.quota || null
  } catch {
    // handled by api
  } finally {
    isLoadingUserClips.value = false
  }
}

const readLocalVideoDuration = (file) =>
  new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const video = document.createElement('video')
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      URL.revokeObjectURL(url)
      resolve(value)
    }
    video.preload = 'metadata'
    video.onloadedmetadata = () => {
      const duration = Number(video.duration)
      finish(Number.isFinite(duration) && duration > 0 ? duration : 0)
    }
    video.onerror = () => finish(0)
    video.src = url
  })

const handleUploadUserClip = async (file) => {
  if (!file || !projectId.value) return

  const maxBytes = Number(userClipQuota.value?.file_limits?.max_bytes) || 200 * 1024 * 1024
  const maxDuration = Number(userClipQuota.value?.file_limits?.max_duration) || 300

  if (file.size > maxBytes) {
    showToast(`Ukuran file melebihi batas ${Math.round(maxBytes / (1024 * 1024))} MB`, 'error')
    return
  }

  const duration = await readLocalVideoDuration(file)
  if (duration > maxDuration + 0.1) {
    const maxMinutes = Math.round((maxDuration / 60) * 10) / 10
    showToast(`Durasi klip melebihi batas ${maxMinutes} menit`, 'error')
    return
  }

  isUploadingUserClip.value = true
  try {
    const res = await api.uploadUserClip(projectId.value, file)
    if (res?.clip) {
      userClips.value = [res.clip, ...userClips.value]
    }
    if (res?.quota) {
      userClipQuota.value = res.quota
    } else {
      await loadUserClips()
    }
    showToast('Klip berhasil diunggah', 'success')
  } catch {
    // handled by api
  } finally {
    isUploadingUserClip.value = false
  }
}

const handleRenameUserClip = async ({ clipId, display_name } = {}) => {
  if (!clipId || !display_name) return
  try {
    const res = await api.renameUserClip(clipId, display_name)
    if (res?.clip) {
      userClips.value = userClips.value.map((clip) =>
        clip.clip_id === clipId ? res.clip : clip,
      )
    }
    await loadTimeline()
    showToast('Nama klip diperbarui', 'success')
  } catch {
    // handled by api
  }
}

const handleDeleteUserClip = async (clip) => {
  if (!clip?.clip_id) return
  if (!window.confirm(`Hapus klip "${clip.display_name}"?`)) return

  try {
    await api.deleteUserClip(clip.clip_id, false)
    userClips.value = userClips.value.filter((item) => item.clip_id !== clip.clip_id)
    await loadUserClips()
    showToast('Klip dihapus', 'success')
  } catch (err) {
    if (err?.status !== 409) {
      showToast(err?.message || 'Gagal menghapus klip', 'error')
      return
    }
    const usageCount = err?.data?.error?.usage_count || 0
    if (
      !window.confirm(
        `Klip ini masih dipakai di ${usageCount} tempat di timeline. Hapus juga dari timeline?`,
      )
    ) {
      return
    }
    try {
      await api.deleteUserClip(clip.clip_id, true)
      userClips.value = userClips.value.filter((item) => item.clip_id !== clip.clip_id)
      await loadTimeline()
      await loadUserClips()
      showToast('Klip dan pemakaian di timeline dihapus', 'success')
    } catch {
      // handled by api
    }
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
    // Upload only stores the file. No transcription, Gemini or B-Roll search is
    // triggered here; the user edits the song first, then presses Generate.
    await api.uploadARoll(projectId.value, file)
    showToast('Lagu tersimpan. Sunting lagu, lalu tekan Generate B-Roll.', 'success')
    pipelineStatus.value = { stage: 'idle', status: 'idle', error_message: null }
    stopPolling()
    await loadProjectDetail()
    await loadTimeline()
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

const loadAudioAnalysisStatus = async () => {
  if (!projectId.value || !arollMedia.value) {
    audioAnalysis.value = null
    return
  }
  try {
    audioAnalysis.value = await api.getAudioAnalysisStatus(
      projectId.value,
      arollMedia.value.media_id,
    )
  } catch {
    audioAnalysis.value = null
  }
}

const openBrollModal = () => {
  brollError.value = ''
  brollAnalysis.value = null
  brollWarnings.value = []
  brollConflict.value = ''
  brollFile.value = null
  brollContextHint.value = ''
  const songDuration = Math.max(1, Number(arollMedia.value?.duration) || 60)
  const range = defaultRangeForWindows(generateAudioWindows.value)
  brollRangeStart.value = range.start
  brollRangeEnd.value =
    range.end > range.start
      ? range.end
      : Math.min(60, songDuration)
  brollRangeTruncated.value = range.truncated
  brollMaxClips.value = 12
  brollMinClipDuration.value = 3
  brollMaxClipDuration.value = 6
  brollMode.value = 'complete'
  brollForceNewTheme.value = false
  brollAppend.value = false
  brollDuration.value = Math.max(0, brollRangeEnd.value - brollRangeStart.value)
  brollAspectRatio.value =
    project.value?.resolution === '720p'
      ? '9:16'
      : project.value?.resolution === '1:1'
        ? '1:1'
        : '16:9'
  isBrollModalOpen.value = true
  void loadAudioAnalysisStatus()
}

const closeBrollModal = () => {
  if (isGeneratingBroll.value) return
  isBrollModalOpen.value = false
}

const submitAutoBroll = async (strategy = 'auto') => {
  if (!projectId.value || isGeneratingBroll.value) return

  const windows = generateAudioWindows.value
  if (!brollFile.value && windows.length === 0) {
    brollError.value = 'Tambahkan klip audio ke timeline terlebih dahulu.'
    return
  }

  // Overlapping audio clips have no single "used part" order; the backend
  // rejects them too. Fail fast with an actionable message.
  if (!brollFile.value && generateWindowsOverlap.value.length > 0) {
    brollError.value =
      'Klip audio bertumpuk di timeline. Rapikan posisi klip audio (jangan saling menimpa) sebelum generate.'
    return
  }

  // The Generate range is measured in TIMELINE seconds and limited to the span
  // actually covered by used audio (the dialog defaults to the whole span).
  const span = generateWindowSpan.value
  const spanEnd = Math.max(2, Number(span.end) || 0)
  const songDuration = Math.max(1, Number(arollMedia.value?.duration) || 60)
  const rawStart = Number(brollRangeStart.value) || 0
  const rawEnd = Number(brollRangeEnd.value) || spanEnd
  const rangeStart = Math.min(Math.max(0, rawStart), Math.max(0, spanEnd - 2))
  const rangeEnd = Math.min(spanEnd, Math.max(rangeStart + 2, rawEnd))

  if (rangeEnd - rangeStart < 2) {
    brollError.value = 'Rentang generate minimal 2 detik dan tidak melebihi audio yang dipakai.'
    return
  }

  isGeneratingBroll.value = true
  brollError.value = ''
  brollWarnings.value = []
  brollAnalysis.value = null
  brollConflict.value = ''
  brollProgress.value = 2
  brollStage.value = 'Memulai'
  brollJobId.value = null
  const requestToken = ++brollRequestToken
  // Capture the exact windows/fingerprint this run uses so a successful
  // generate can record them as the session (for the "audio changed" banner).
  const requestWindows = brollFile.value ? [] : windows.map((window) => ({ ...window }))
  const requestFingerprint = brollFile.value
    ? null
    : audioWindowsFingerprint(requestWindows)

  const formData = new FormData()
  formData.append('contextHint', brollContextHint.value.trim())
  formData.append('aspectRatio', brollAspectRatio.value)
  formData.append('duration', String(songDuration))
  formData.append('rangeStart', String(rangeStart))
  formData.append('rangeEnd', String(rangeEnd))
  formData.append('maxClips', String(Math.round(brollMaxClips.value) || 12))
  formData.append('minClipDuration', String(brollMinClipDuration.value || 3))
  formData.append('maxClipDuration', String(brollMaxClipDuration.value || 6))
  formData.append('strategy', strategy)
  formData.append('mode', brollMode.value === 'precision' ? 'precision' : 'complete')
  // Reuse the theme of this exact audio window unless the user asked for a new
  // one or the audio arrangement changed.
  if (reusableBrollTheme.value) {
    formData.append('fixedVisualTheme', reusableBrollTheme.value)
  }
  if (brollFile.value) {
    // A file picked in the dialog is analysed in full; timeline windows do not
    // apply to a different source file.
    formData.append('file', brollFile.value)
  } else if (windows.length > 0) {
    formData.append('mediaId', String(arollMedia.value?.media_id ?? ''))
    formData.append('audioWindows', JSON.stringify(windows))
    formData.append('audioFingerprint', audioWindowsFingerprint(windows))
  }

  const stopPolling = () => {
    if (brollPollTimer) {
      clearInterval(brollPollTimer)
      brollPollTimer = null
    }
  }

  const finish = () => {
    stopPolling()
    if (requestToken === brollRequestToken) {
      isGeneratingBroll.value = false
    }
  }

  const poll = async () => {
    if (!brollJobId.value) return
    try {
      const job = await api.getAutoBrollJob(projectId.value, brollJobId.value)
      if (requestToken !== brollRequestToken) return
      brollProgress.value = job.progress ?? brollProgress.value
      brollStage.value = job.stage || brollStage.value

      if (job.status === 'done' && job.result) {
        const res = job.result
        brollAnalysis.value = res.analysis
        brollWarnings.value = res.warnings || []
        brollUndoToken.value = res.analysis?.undo_token || null
        // Remember the arrangement this generate used so later audio edits can
        // show the "song changed" banner (informational only).
        if (requestFingerprint) {
          setBrollSession(
            {
              fingerprint: requestFingerprint,
              windows: requestWindows,
              createdAt: Date.now(),
            },
            api,
          )
          // Remember the global theme for this audio window so the next
          // generate on the same range keeps the same visual theme.
          const themeSession = buildThemeSession({
            theme: res.analysis?.visual_theme,
            fingerprint: requestFingerprint,
            windows: requestWindows,
            createdAt: Date.now(),
          })
          if (themeSession) setBrollTheme(themeSession, api)
          // The new theme is now the stored one, so a following generate reuses
          // it instead of generating yet another theme.
          brollForceNewTheme.value = false
        }
        showToast('B-Roll AI berhasil disinkronkan ke timeline', 'success')
        finish()
        await loadTimeline()
        await loadProjectDetail()
      } else if (job.status === 'conflict') {
        brollConflict.value = job.conflict_message || 'Rentang sudah berisi klip B-Roll.'
        finish()
      } else if (job.status === 'failed') {
        brollError.value = job.error || 'Gagal membuat B-Roll AI.'
        showToast(brollError.value, 'error')
        finish()
      } else if (job.status === 'cancelled') {
        brollStage.value = 'Dibatalkan'
        finish()
      }
    } catch (err) {
      if (requestToken !== brollRequestToken) return
      brollError.value = err?.message || 'Gagal memuat status B-Roll.'
      finish()
    }
  }

  try {
    const res = await api.generateAutoBroll(projectId.value, formData, { silent: true })
    if (requestToken !== brollRequestToken) return
    brollJobId.value = res.job_id
    stopPolling()
    brollPollTimer = setInterval(poll, 1200)
    void poll()
  } catch (err) {
    const code = err?.data?.error?.code
    if (err?.status === 409 && code === 'TIMELINE_CONFLICT') {
      brollConflict.value = err?.message || 'Rentang sudah berisi klip B-Roll.'
    } else {
      brollError.value = err?.message || 'Gagal membuat B-Roll AI.'
      showToast(brollError.value, 'error')
    }
    finish()
  }
}

const cancelBrollGeneration = async () => {
  if (!projectId.value || !brollJobId.value) {
    brollRequestToken += 1
    isGeneratingBroll.value = false
    return
  }
  try {
    await api.cancelAutoBrollJob(projectId.value, brollJobId.value)
  } catch {
    // ignore
  }
  brollRequestToken += 1
  if (brollPollTimer) {
    clearInterval(brollPollTimer)
    brollPollTimer = null
  }
  isGeneratingBroll.value = false
  brollStage.value = 'Dibatalkan'
}

const resolveBrollConflict = (strategy) => {
  brollConflict.value = ''
  submitAutoBroll(strategy)
}

const cancelBrollConflict = () => {
  brollConflict.value = ''
}

const handleUndoBroll = async () => {
  if (!projectId.value || !brollUndoToken.value || isUndoingBroll.value) return
  isUndoingBroll.value = true
  try {
    await api.undoAutoBroll(projectId.value, brollUndoToken.value)
    brollUndoToken.value = null
    brollAnalysis.value = null
    brollWarnings.value = []
    showToast('Generate B-Roll terakhir diurungkan', 'success')
    await loadTimeline()
    await loadProjectDetail()
  } catch (err) {
    showToast(err?.message || 'Gagal mengurungkan generate B-Roll', 'error')
  } finally {
    isUndoingBroll.value = false
  }
}

const handleMoveAutoBrollToV1 = async () => {
  if (!projectId.value) return
  const ok = window.confirm(
    'Pindahkan klip B-Roll OTOMATIS dari V2+ ke V1?\n\nKlip manual tidak disentuh. Klip yang bentrok dengan V1 dilewati. Tindakan ini bisa diurungkan.',
  )
  if (!ok) return
  try {
    const res = await api.moveAutoBrollToV1(projectId.value)
    await loadTimeline()
    const moved = Number(res?.moved) || 0
    const skipped = Number(res?.skipped) || 0
    if (moved === 0) {
      showToast(
        skipped > 0
          ? `Tidak ada klip yang bisa dipindah (${skipped} bentrok dengan V1)`
          : 'Tidak ada klip otomatis di V2+ untuk dipindah',
        'info',
      )
      return
    }
    showToast(
      `${moved} klip otomatis dipindah ke V1${skipped ? `, ${skipped} dilewati` : ''}`,
      'success',
    )
    if (res?.undo_token && window.confirm(`Urungkan pemindahan ${moved} klip ke V1 sekarang?`)) {
      await api.undoMoveAutoBrollToV1(projectId.value, res.undo_token)
      await loadTimeline()
      showToast('Pemindahan ke V1 diurungkan', 'info')
    }
  } catch (err) {
    showToast(err?.message || 'Gagal memindahkan klip ke V1', 'error')
  }
}

const handleGenerateNextRange = () => {
  const spanEnd = Math.max(1, Number(generateWindowSpan.value.end) || 0)
  const start = Math.min(Number(brollRangeEnd.value) || 0, spanEnd)
  const end = Math.min(start + 60, spanEnd)
  if (end - start < 2) {
    showToast('Tidak ada rentang audio terpakai yang tersisa untuk di-generate', 'info')
    return
  }
  brollRangeStart.value = start
  brollRangeEnd.value = end
  brollRangeTruncated.value = false
  // `auto` appends when the next range is free and asks for confirmation if not.
  submitAutoBroll('auto')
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
  regenKeyword.value =
    clip.b_roll?.search_query || clip.user_clip?.display_name || clip.asset?.title || ''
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

const openAutoSubtitle = () => {
  isAutoSubtitleOpen.value = true
}

const closeAutoSubtitle = () => {
  isAutoSubtitleOpen.value = false
}

// Apply reviewed subtitle lines as text clips. Cue times are measured against
// the source audio, so map them through the A-Roll audio clip position/trim
// before placing them on the timeline (preview and ASS export both read the
// resulting timeline start/end, so they stay consistent).
const handleApplySubtitles = ({
  cues,
  shiftSeconds = 0,
  timelineMapped = false,
  audioWindows = [],
  sourceCues = [],
} = {}) => {
  const list = Array.isArray(cues) ? cues : []
  if (!list.length) return
  // When the backend already mapped cues through the used audio windows, the
  // times are timeline time — do not map again. Legacy responses are mapped
  // through the main audio clip as before.
  const shift = Number(shiftSeconds) || 0
  const windows = timelineMapped ? normalizeAudioWindows(audioWindows) : []
  const placed = timelineMapped
    ? list.map((cue) => {
        const start = Math.max(0, Number(cue.start) + shift)
        const end = Math.max(start, Number(cue.end) + shift)
        return {
          start,
          end,
          text: String(cue.text || ''),
          type: cue.type === 'instrument' ? 'instrument' : 'lyric',
        }
      })
    : prepareCuesForTimeline(list, {
        audioClip:
          audioClips.value.find((clip) => clip.mediaId === arollMedia.value?.media_id) ||
          audioClips.value[0] ||
          null,
        shiftSeconds: shift,
      })

  const textClipIds = []
  const snapshots = {}
  let added = 0
  for (let index = 0; index < placed.length; index += 1) {
    const cue = placed[index]
    const start = clamp(cue.start, 0, Math.max(0, maxTimelineDuration.value - 0.3))
    const rawDuration = cue.end - cue.start
    const duration = clamp(rawDuration > 0 ? rawDuration : 1, 0.5, 30)
    const created = addTextClip(
      { text: String(cue.text || '').slice(0, 500), start, duration, ...textPresetStyle(DEFAULT_TEXT_PRESET) },
      api,
    )
    if (!created) continue
    added += 1
    textClipIds.push(created.id)
    // Source range is derived from the timeline cue BEFORE the optional global
    // shift, mapped back through the windows that produced it.
    const sourceCue = list[index]
    const range = windows.length
      ? timelineCueToSourceRange(
          { start: sourceCue?.start ?? cue.start, end: sourceCue?.end ?? cue.end },
          windows,
        )
      : { sourceStart: cue.start, sourceEnd: cue.end }
    if (range) snapshots[created.id] = buildClipSnapshot(created, range)
  }

  if (added > 0) {
    // Store a re-alignable session: source cues + windows + clip ids + snapshots
    // (snapshots let "Sesuaikan subtitle" avoid overwriting manual edits).
    const sessionSourceCues = (Array.isArray(sourceCues) ? sourceCues : [])
      .map((cue) => ({
        sourceStart: Number(cue?.source_start ?? cue?.sourceStart),
        sourceEnd: Number(cue?.source_end ?? cue?.sourceEnd),
        text: String(cue?.text || ''),
        type: cue?.type === 'instrument' ? 'instrument' : 'lyric',
        lowConfidence: cue?.low_confidence === true || cue?.lowConfidence === true,
        repeated: cue?.repeated === true,
      }))
      .filter((cue) => Number.isFinite(cue.sourceStart) && Number.isFinite(cue.sourceEnd))
    const sessionWindows = windows.length ? windows : generateAudioWindows.value
    setSubtitleSession(
      {
        sourceType: 'whisper',
        mediaId: arollMedia.value?.media_id ?? null,
        fingerprint: audioWindowsFingerprint(sessionWindows),
        windows: sessionWindows,
        cues: sessionSourceCues,
        textClipIds,
        snapshots,
        createdAt: Date.now(),
      },
      api,
    )
    subtitleAdjustUndo.value = null
    showToast(`${added} baris subtitle ditambahkan ke timeline`, 'success')
    isAutoSubtitleOpen.value = false
  } else {
    showToast('Tidak ada baris subtitle yang bisa ditambahkan', 'info')
  }
}

/**
 * Re-align the recorded subtitle session to the current audio windows, using
 * the stored SOURCE cues (no Whisper/Gemini). Only clips that were created by
 * this session and have NOT been manually edited are moved; the rest are
 * skipped and reported. A one-step undo restores the previous times.
 */
const adjustSubtitlesFromSession = () => {
  const session = subtitleSession.value
  if (!session || !isSupportedSubtitleSession(session)) {
    showToast('Belum ada subtitle dari sesi ini untuk disesuaikan', 'info')
    return
  }
  if (!hasAudioClips.value) {
    showToast(
      'Semua klip audio sudah dihapus. Tambahkan lagu lagi lalu buat subtitle baru.',
      'info',
    )
    return
  }
  const currentMediaId = arollMedia.value?.media_id ?? null
  if (
    session.mediaId != null &&
    currentMediaId != null &&
    session.mediaId !== currentMediaId
  ) {
    showToast('Lagu sudah diganti dengan file lain. Buat subtitle baru untuk lagu ini.', 'info')
    return
  }
  if (generateWindowsOverlap.value.length > 0) {
    showToast('Klip audio bertumpuk di timeline. Rapikan dulu sebelum menyesuaikan subtitle.', 'info')
    return
  }
  const windows = generateAudioWindows.value
  const snapshots = { ...(session.snapshots || {}) }
  const plan = planSubtitleAdjustment(session, textClips.value, windows)
  const before = []
  let updated = 0
  for (const update of plan.updates) {
    const clip = textClips.value.find((item) => item.id === update.id)
    if (!clip) continue
    before.push({ id: update.id, start: clip.start, duration: clip.duration })
    const updatedClip = updateTextClip(
      update.id,
      { start: update.start, duration: update.duration },
      api,
    )
    if (updatedClip) {
      snapshots[update.id] = buildClipSnapshot(updatedClip, {
        sourceStart: update.sourceStart,
        sourceEnd: update.sourceEnd,
      })
    }
    updated += 1
  }

  if (updated > 0) {
    setSubtitleSession(
      {
        ...session,
        fingerprint: audioWindowsFingerprint(windows),
        windows,
        snapshots,
        updatedAt: Date.now(),
      },
      api,
    )
    subtitleAdjustUndo.value = { before, previousSession: session }
  }

  const notes = []
  if (updated > 0) notes.push(`${updated} baris disesuaikan`)
  if (plan.skippedManual > 0) notes.push(`${plan.skippedManual} baris diedit manual (dilewati)`)
  if (plan.skippedOutside > 0) notes.push(`${plan.skippedOutside} baris di luar audio terpakai (dilewati)`)
  if (notes.length === 0) {
    showToast('Tidak ada baris subtitle yang bisa disesuaikan', 'info')
    return
  }
  showToast(notes.join(' · '), updated > 0 ? 'success' : 'info')
}

const undoSubtitleAdjustment = () => {
  const undo = subtitleAdjustUndo.value
  if (!undo) return
  for (const item of undo.before || []) {
    updateTextClip(item.id, { start: item.start, duration: item.duration }, api)
  }
  if (undo.previousSession) setSubtitleSession(undo.previousSession, api)
  subtitleAdjustUndo.value = null
  showToast('Penyesuaian subtitle diurungkan', 'success')
}

const dismissAudioChanged = () => {
  setDismissedAudioFingerprint(currentAudioFingerprint.value, api)
}

const handleTextPatch = (payload) => {
  if (!payload?.id) return
  const { id, ...patch } = payload
  updateTextClip(id, patch, api)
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

const handleBrollClipFade = ({ edlId, fadeIn, fadeOut } = {}) => {
  if (edlId == null) return
  if (fadeIn != null) setBrollFade(edlId, 'fadeIn', fadeIn, api)
  if (fadeOut != null) setBrollFade(edlId, 'fadeOut', fadeOut, api)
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

const handleAddTrack = () => {
  const track = addTrack(api)
  if (track) {
    showToast(`Track ${track.name} ditambahkan`, 'success')
  }
  return track
}

const handlePatchTrack = (patch) => {
  if (!patch?.id) return
  updateTrack(patch.id, patch, api)
}

const handleDeleteTrack = async (track) => {
  if (!track?.id) return
  const sameKind = tracks.value.filter((item) => item.kind === track.kind)
  if (sameKind.length <= 1) {
    showToast(
      track.kind === 'video'
        ? 'Minimal harus tersisa satu track video.'
        : track.kind === 'audio'
          ? 'Minimal harus tersisa satu track audio.'
          : 'Minimal harus tersisa satu track teks.',
      'info',
    )
    return
  }

  const trackVideoClips = timeline.value.filter(
    (clip) => (clip.track_layer || 'V1') === track.id,
  )
  const clipCount =
    track.kind === 'video'
      ? trackVideoClips.length
      : track.kind === 'text'
        ? textClips.value.length
        : audioClips.value.length

  if (
    clipCount > 0 &&
    !window.confirm(
      `Track ${track.id} berisi ${clipCount} klip. Hapus track beserta klipnya?`,
    )
  ) {
    return
  }

  try {
    for (const clip of trackVideoClips) {
      await api.deleteTimeline(clip.edl_id)
    }
  } catch {
    // handled by api
  }

  if (selectedClip.value && trackVideoClips.some((clip) => clip.edl_id === selectedClip.value.edl_id)) {
    selectedClip.value = null
  }
  if (track.kind === 'text' && selectedTextClip.value) {
    selectedTextClip.value = null
  }
  if (track.kind === 'audio' && selectedAudioClip.value) {
    selectedAudioClip.value = null
  }

  const result = removeTrack(track.id, api)
  if (!result.ok) {
    showToast('Track tidak dapat dihapus.', 'info')
    return
  }

  refreshTransport()
  await loadTimeline()
  showToast(`Track ${track.id} dihapus`, 'success')
}

const handleMoveClipTrack = async ({ edlId, trackId } = {}) => {
  if (!projectId.value || !edlId || !trackId) return
  const clip = timeline.value.find((item) => item.edl_id === edlId)
  if (!clip) return
  const target = trackId === '__new__' ? handleAddTrack()?.id : trackId
  if (!target || target === clip.track_layer) return
  try {
    const res = await api.patchTimeline(projectId.value, edlId, {
      track_layer: target,
    })
    timeline.value = timeline.value.map((item) =>
      item.edl_id === edlId ? res.timeline_item : item,
    )
    if (selectedClip.value?.edl_id === edlId) {
      selectedClip.value = res.timeline_item
    }
    showToast(`Klip dipindah ke ${target}`, 'success')
    await loadTimeline()
  } catch {
    await loadTimeline()
  }
}

const handleClipSettings = (payload) => {
  if (!payload?.id) return
  setClipSettings(payload.id, payload.patch || {}, api)
  refreshTransport()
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

const handleRegenerateClip = async (payload) => {
  if (!selectedClip.value) return
  isRegenerating.value = true
  try {
    const res = await api.regenerateTimeline(
      selectedClip.value.edl_id,
      payload || regenKeyword.value.trim() || undefined,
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
  const targetClip = timeline.value.find((item) => item.edl_id === targetId)
  if (isClipTrackLocked(targetClip)) {
    showToast('Track klip terkunci. Buka kunci untuk menghapus klip.', 'info')
    return
  }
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

const isClipTrackLocked = (clip) => {
  if (!clip) return false
  const track = tracks.value.find(
    (item) => item.id === (clip.track_layer || 'V1'),
  )
  return Boolean(track?.locked)
}

const clipUnderPlayhead = (collection, getStart, getEnd, margin = 0.2) => {
  const at = currentTime.value
  return (
    collection.find(
      (clip) => at > getStart(clip) + margin && at < getEnd(clip) - margin,
    ) || null
  )
}

const handleSplitSelection = async () => {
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
  if (selectedClip.value) {
    await handleSplitClip(selectedClip.value)
    return
  }

  const textTarget = clipUnderPlayhead(
    textClips.value,
    (clip) => clip.start,
    (clip) => clip.end,
  )
  if (textTarget) {
    const right = splitTextClip(textTarget.id, currentTime.value, api)
    if (right) {
      selectTextClip(right, { resetPlayhead: false })
      showToast('Klip teks di bawah playhead dibagi', 'success')
    }
    return
  }

  const audioTarget = clipUnderPlayhead(
    audioClips.value,
    (clip) => clip.start,
    (clip) => clip.start + Math.max(0.2, clip.offsetEnd - clip.offsetStart),
  )
  if (audioTarget) {
    const right = splitAudioClip(audioTarget.id, currentTime.value, api)
    if (right) {
      selectedAudioClip.value = right
      refreshTransport()
      showToast('Klip audio di bawah playhead dibagi', 'success')
    }
    return
  }

  const videoTarget = clipUnderPlayhead(
    timeline.value,
    (clip) => clip.start_pos,
    (clip) => clip.end_pos,
    0.15,
  )
  if (videoTarget) {
    await handleSplitClip(videoTarget)
    return
  }

  showToast('Letakkan playhead di atas klip yang ingin dibagi', 'info')
}

const handleTrimSelection = async (direction) => {
  const at = currentTime.value
  const inside = (start, end, margin = 0.2) =>
    at > start + margin && at < end - margin
  const applyText = (clip) => {
    if (!clip) return false
    if (!inside(clip.start, clip.end)) {
      showToast('Letakkan playhead di dalam klip teks terlebih dahulu', 'info')
      return true
    }
    const updated =
      direction === 'front'
        ? trimTextClipFront(clip.id, at, api)
        : trimTextClipBack(clip.id, at, api)
    if (updated) {
      syncSelectedTextClip(clip.id)
      showToast('Klip teks dipotong di playhead', 'success')
    }
    return true
  }
  const applyAudio = (clip) => {
    if (!clip) return false
    const end = clip.start + Math.max(0.2, clip.offsetEnd - clip.offsetStart)
    if (!inside(clip.start, end)) {
      showToast('Letakkan playhead di dalam klip audio terlebih dahulu', 'info')
      return true
    }
    const updated =
      direction === 'front'
        ? trimAudioClipFront(clip.id, at, api)
        : trimAudioClipBack(clip.id, at, api)
    if (updated) {
      syncSelectedAudioClip(clip.id)
      refreshTransport()
      showToast('Klip audio dipotong di playhead', 'success')
    }
    return true
  }
  const applyVideo = async (clip) => {
    if (!clip) return false
    if (!inside(clip.start_pos, clip.end_pos, 0.15)) {
      showToast('Letakkan playhead di dalam klip video terlebih dahulu', 'info')
      return true
    }
    if (isClipTrackLocked(clip)) {
      showToast('Track klip terkunci. Buka kunci untuk memotong klip.', 'info')
      return true
    }
    await handleClipRangePatch({
      edlId: clip.edl_id,
      start: direction === 'front' ? at : clip.start_pos,
      end: direction === 'back' ? at : clip.end_pos,
    })
    refreshTransport()
    showToast('Klip video dipotong di playhead', 'success')
    return true
  }

  if (selectedTextClip.value && applyText(selectedTextClip.value)) return
  if (selectedAudioClip.value && applyAudio(selectedAudioClip.value)) return
  if (selectedClip.value && (await applyVideo(selectedClip.value))) return

  const textTarget = clipUnderPlayhead(
    textClips.value,
    (clip) => clip.start,
    (clip) => clip.end,
  )
  if (textTarget && applyText(textTarget)) return

  const audioTarget = clipUnderPlayhead(
    audioClips.value,
    (clip) => clip.start,
    (clip) => clip.start + Math.max(0.2, clip.offsetEnd - clip.offsetStart),
  )
  if (audioTarget && applyAudio(audioTarget)) return

  const videoTarget = clipUnderPlayhead(
    timeline.value,
    (clip) => clip.start_pos,
    (clip) => clip.end_pos,
    0.15,
  )
  if (videoTarget && (await applyVideo(videoTarget))) return

  showToast('Letakkan playhead di atas klip yang ingin dipotong', 'info')
}

const handleSplitClip = async (target) => {
  const clip = target || selectedClip.value
  if (!clip || !projectId.value) return
  if (isClipTrackLocked(clip)) {
    showToast('Track klip terkunci. Buka kunci untuk membagi klip.', 'info')
    return
  }
  const at = currentTime.value
  if (at <= clip.start_pos + 0.15 || at >= clip.end_pos - 0.15) {
    showToast('Letakkan playhead di dalam klip yang dipilih', 'info')
    return
  }

  if (!clip.asset_id && !clip.user_clip_id && !clip.b_roll?.source_url) {
    showToast('Sumber klip tidak tersedia untuk dibagi', 'info')
    return
  }

  const before = { start_pos: clip.start_pos, end_pos: clip.end_pos }
  const originalEnd = clip.end_pos
  const originalFade = getBrollFade(clip.edl_id)
  isPatchingClip.value = true
  try {
    await api.patchTimeline(projectId.value, clip.edl_id, {
      start_pos: clip.start_pos,
      end_pos: at,
    })

    const payload = {
      source: clip.user_clip_id ? 'user_clip' : clip.asset_id ? 'internal' : 'external',
      start_pos: at,
      end_pos: originalEnd,
      track_layer: clip.track_layer || 'V1',
    }
    if (clip.user_clip_id) {
      payload.user_clip_id = clip.user_clip_id
    } else if (clip.asset_id) {
      payload.asset_id = clip.asset_id
    } else {
      payload.provider = clip.b_roll?.provider || 'pexels'
      payload.preview_url = clip.b_roll?.source_url
      payload.q = clip.b_roll?.search_query || 'b-roll'
      if (clip.b_roll?.external_id) payload.external_id = clip.b_roll.external_id
      if (clip.b_roll?.external_file) payload.external_file = clip.b_roll.external_file
      if (clip.b_roll?.tags) payload.tags = String(clip.b_roll.tags).split(',').map((t) => t.trim()).filter(Boolean)
    }

    const res = await api.addTimelineFromSearch(projectId.value, payload)
    const newItem = res?.timeline_item
    if (newItem) {
      copyClipSettings(clip.edl_id, newItem.edl_id, api)
    }
    if (newItem && (originalFade.fadeIn > 0 || originalFade.fadeOut > 0)) {
      setBrollFade(newItem.edl_id, 'fadeIn', originalFade.fadeIn, api)
      setBrollFade(newItem.edl_id, 'fadeOut', originalFade.fadeOut, api)
    }
    showToast('Klip dibagi di playhead', 'success')
    await loadTimeline()
    if (newItem) {
      const refreshed = timeline.value.find((item) => item.edl_id === newItem.edl_id)
      if (refreshed) selectClip(refreshed, { resetPlayhead: false })
    }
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

const suggestionCache = new Map()
let suggestionRequestId = 0

const loadSuggestionsForQuery = async (query, backendSuggestions = []) => {
  if (Array.isArray(backendSuggestions) && backendSuggestions.length > 0) {
    searchSuggestions.value = backendSuggestions.slice(0, 6)
    return
  }

  const normalized = String(query || '').trim().toLowerCase()
  if (!normalized) {
    searchSuggestions.value = []
    return
  }

  if (suggestionCache.has(normalized)) {
    searchSuggestions.value = suggestionCache.get(normalized) || []
    return
  }

  const requestId = ++suggestionRequestId
  try {
    const res = await api.getBrollSuggestions(query)
    const keywords = Array.isArray(res?.keywords) ? res.keywords.slice(0, 6) : []
    suggestionCache.set(normalized, keywords)
    if (
      requestId === suggestionRequestId &&
      searchQuery.value.trim().toLowerCase() === normalized
    ) {
      searchSuggestions.value = keywords
    }
  } catch {
    if (requestId === suggestionRequestId) {
      searchSuggestions.value = []
    }
  }
}

const handleSearchBroll = () => {
  const query = searchQuery.value.trim()
  if (!query || query.length < 2) {
    showToast('Masukkan minimal 2 karakter pencarian', 'info')
    return
  }
  // Open the dedicated results page, preserving the current project so clips
  // can be added straight back to this timeline.
  router.push({
    name: 'search',
    query: {
      q: query,
      source: searchSource.value,
      ...(projectId.value ? { project: String(projectId.value) } : {}),
    },
  })
}

const handleSearchSuggestion = (value) => {
  if (!value) return
  searchQuery.value = value
  handleSearchBroll()
}

const handleSearchSourceChange = (value) => {
  const next = SEARCH_SOURCES.includes(value) ? value : 'all'
  searchSource.value = next
  try {
    sessionStorage.setItem(SEARCH_SOURCE_KEY, next)
  } catch {
    // Session storage may be unavailable (private mode); the chip still works.
  }
}

const normalizeIncoming = (item) => {
  if (item?.kind) return item
  if (item?.user_clip_id || item?.clip_id) {
    return {
      kind: 'user_clip',
      user_clip_id: item.user_clip_id || item.clip_id,
      title: item.title || item.display_name,
    }
  }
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
    external_id: item.external_id !== undefined ? String(item.external_id) : String(item.id),
    external_file: item.external_file || undefined,
    preview_url: item.preview_url || item.thumbnail_url,
    thumbnail_url: item.thumbnail_url || undefined,
    q: searchQuery.value || item.title,
    title: item.title,
  }
}

// Manual clips (search results, internal assets, drops) go to the video track
// the user is working on: the track of the currently selected clip when it is a
// video clip, otherwise the first video track (V1 by default). V2+ is only
// created when the user adds a track explicitly.
const resolveManualVideoTrack = () => {
  const selected = selectedClip.value
  if (selected) {
    const trackId = selected.track_layer || 'V1'
    const track = (tracks.value || []).find((item) => item.id === trackId && item.kind === 'video')
    if (track) return trackId
  }
  const first = visibleVideoTracks.value[0]
  return first ? first.id : 'V1'
}

// Find a free start on `trackId` at or after `desired` (no overlap with existing
// clips on that track), for a clip of `length` seconds.
const findFreeStartOnTrack = (trackId, desired, length = 5) => {
  const clips = timeline.value
    .filter((clip) => (clip.track_layer || 'V1') === trackId)
    .sort((a, b) => a.start_pos - b.start_pos)
  let start = Math.max(0, Number(desired) || 0)
  const span = Math.max(0.3, Number(length) || 5)
  for (const clip of clips) {
    if (start + span <= clip.start_pos + 0.001) break
    if (start < clip.end_pos && start + span > clip.start_pos) {
      start = clip.end_pos
    }
  }
  return clamp(start, 0, Math.max(0, maxTimelineDuration.value - 0.3))
}

const addNormalizedItem = async (incoming, startPos) => {
  if (!projectId.value) return
  const item = normalizeIncoming(incoming)
  if (item.kind === 'external' && !item.preview_url) {
    showToast('Klip tidak memiliki URL pratinjau', 'error')
    return
  }
  addingClipId.value =
    item.user_clip_id || item.asset_id || item.external_id || item.preview_url
  try {
    const targetTrack = resolveManualVideoTrack()
    const desired = Number.isFinite(Number(startPos)) ? Number(startPos) : 0
    const freeStart = findFreeStartOnTrack(targetTrack, desired)
    const payload = {
      source: item.kind,
      start_pos: freeStart,
      track_layer: targetTrack,
    }
    if (item.kind === 'external') {
      payload.provider = item.provider || 'pexels'
      payload.preview_url = item.preview_url
      payload.q = item.q || searchQuery.value || item.title
      if (item.external_id !== undefined) {
        payload.external_id = String(item.external_id)
      }
      if (item.external_file) payload.external_file = item.external_file
      if (item.thumbnail_url) payload.thumbnail_url = item.thumbnail_url
      if (item.title) payload.title = item.title
    } else if (item.kind === 'user_clip') {
      payload.user_clip_id = item.user_clip_id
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

const trackEnd = (trackId) => {
  const end = timeline.value
    .filter((clip) => (clip.track_layer || 'V1') === trackId)
    .reduce((acc, clip) => Math.max(acc, clip.end_pos), 0)
  return end
}

const handleAddItem = async (item) => {
  await addNormalizedItem(item, trackEnd(resolveManualVideoTrack()))
}

const handleAddInternalToTimeline = async (asset) => {
  await addNormalizedItem(
    { kind: 'internal', asset_id: asset.asset_id, title: asset.title },
    trackEnd(resolveManualVideoTrack()),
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
      per_page: 6,
    })
    alternativeResults.value = res.results || []
  } catch {
    // handled by api
  } finally {
    isSearchingAlternatives.value = false
  }
}

const handleUseAlternative = (item) => {
  if (!item) return
  if (!item.preview_url) {
    showToast('Klip alternatif tidak memiliki URL video', 'error')
    return
  }
  const query = item.title || regenKeyword.value
  regenKeyword.value = query
  alternativeResults.value = []
  handleRegenerateClip({
    preview_url: item.preview_url,
    provider: item.provider || 'pixabay',
    external_id: item.external_id !== undefined ? String(item.external_id) : String(item.id),
    external_file: item.external_file || undefined,
    tags: Array.isArray(item.tags) ? item.tags : [],
    search_query: query,
  })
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
  if (settingsModal.isOpen.value) return

  // The subtitle dialog owns the keyboard (typing in review fields).
  if (isAutoSubtitleOpen.value) return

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
    (event.key === 'q' || event.key === 'Q') &&
    !isInput &&
    !event.ctrlKey &&
    !event.metaKey
  ) {
    event.preventDefault()
    handleTrimSelection('front')
    return
  }

  if (
    (event.key === 'w' || event.key === 'W') &&
    !isInput &&
    !event.ctrlKey &&
    !event.metaKey
  ) {
    event.preventDefault()
    handleTrimSelection('back')
    return
  }

  if (
    (event.key === 's' || event.key === 'S') &&
    !isInput &&
    !event.ctrlKey &&
    !event.metaKey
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
  await loadUserClips()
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
      :show-pipeline-status="showPipelineStatus"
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
      @open-settings="settingsModal.open()"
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

    <div
      v-if="showAudioChangedBanner"
      class="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-ochre/50 bg-ochre/10 px-4 py-2 text-xs"
      role="status"
    >
      <div class="flex min-w-0 items-center gap-2">
        <CircleAlert class="h-4 w-4 shrink-0 text-ochre" />
        <span class="shrink-0 font-semibold text-ochre">Lagu sudah diubah sejak terakhir generate.</span>
        <span class="truncate text-mist">
          B-Roll dan subtitle lama belum mengikuti suntingan terbaru.
        </span>
      </div>
      <div class="flex shrink-0 flex-wrap items-center gap-2">
        <button
          type="button"
          class="rounded-chip border border-brand/40 bg-brand/15 px-2.5 py-1 text-[11px] font-semibold text-brand transition-colors hover:bg-brand/25 disabled:opacity-40"
          :disabled="!hasAudioClips"
          @click="openBrollModal"
        >
          Generate ulang
        </button>
        <button
          type="button"
          class="rounded-chip border border-edge bg-raise px-2.5 py-1 text-[11px] font-medium text-ink transition-colors hover:bg-edge"
          @click="adjustSubtitlesFromSession"
        >
          Sesuaikan subtitle
        </button>
        <button
          type="button"
          class="rounded-chip border border-edge bg-raise px-2.5 py-1 text-[11px] font-medium text-mist transition-colors hover:bg-edge hover:text-ink"
          @click="dismissAudioChanged"
        >
          Abaikan
        </button>
      </div>
    </div>

    <div
      v-if="subtitleAdjustUndo"
      class="flex shrink-0 items-center justify-between gap-3 border-b border-edge bg-raise/60 px-4 py-1.5 text-xs"
      role="status"
    >
      <span class="text-mist">Subtitle sudah disesuaikan ke lagu hasil suntingan.</span>
      <button
        type="button"
        class="shrink-0 rounded-chip border border-edge bg-panel px-2.5 py-1 text-[11px] font-medium text-ink transition-colors hover:bg-edge"
        @click="undoSubtitleAdjustment"
      >
        Urungkan
      </button>
    </div>

    <WorkspaceOnboarding
      v-if="showWorkspaceOnboarding"
      :is-generating="isGeneratingBroll"
      :window-count="generateAudioWindows.length"
      :used-duration="generateWindowSpan.totalDuration"
      @generate="openBrollModal"
      @subtitle="openAutoSubtitle"
    />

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
            :search-message="searchMessage"
            :search-suggestions="searchSuggestions"
            :ai-clips="aiClips"
            :internal-assets="internalAssets"
            :is-loading-internal="isLoadingInternal"
            :user-clips="userClips"
            :is-loading-user-clips="isLoadingUserClips"
            :is-uploading-user-clip="isUploadingUserClip"
            :user-clip-quota="userClipQuota"
            :user-id="currentUserId"
            :adding-clip-id="addingClipId"
            :aroll-media="arollMedia"
            :selected-clip="selectedClip"
            :is-generating-broll="isGeneratingBroll"
            :has-audio-clips="hasAudioClips"
            :text-clips="textClips"
            :selected-text-clip="selectedTextClip"
            @update:activeTab="activeTab = $event"
            @update:searchQuery="searchQuery = $event"
                @update:searchSource="handleSearchSourceChange"
            @search="handleSearchBroll"
            @search-suggestion="handleSearchSuggestion"
            @add-item="handleAddItem"
            @add-internal="handleAddInternalToTimeline"
            @refresh-internal="loadInternalAssets"
            @upload-user-clip="handleUploadUserClip"
            @rename-user-clip="handleRenameUserClip"
            @delete-user-clip="handleDeleteUserClip"
            @open-ai="openBrollModal"
            @select-clip="selectClip"
            @upload-aroll="triggerUploadARoll"
            @add-text="handleAddText"
            @select-text="selectTextClip"
            @apply-transition="handleApplyTransition"
            @open-auto-subtitle="openAutoSubtitle"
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
              :video-layers="activeVideoLayers"
              :selected-clip="selectedClip"
              :clip-settings="clipSettings"
              :broll-fades="brollFades"
              @update:aspectRatio="aspectRatio = $event"
              @toggle-play="togglePlay"
              @rewind="rewindTimeline"
              @upload-aroll="triggerUploadARoll"
              @select-text="selectTextClip"
              @update:textPosition="handleTextPosition"
              @update:textContent="handleTextContent"
              @select-clip="selectClip($event, { resetPlayhead: false })"
              @update:clipSettings="handleClipSettings"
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
            :clip-settings="selectedClipSettings"
            :transition="selectedTransition"
            :transition-max="selectedTransitionMax"
            @update:clipStart="clipStart = $event"
            @update:clipEnd="clipEnd = $event"
            @update:transitionDuration="handleTransitionDuration"
            @remove-transition="handleRemoveTransition"
            @update:regenKeyword="regenKeyword = $event"
            @patch="handlePatchClip()"
            @regenerate="handleRegenerateClip"
            @delete="handleDeleteSelection(selectedClip?.edl_id)"
            @search-alternatives="handleSearchAlternatives"
            @use-alternative="handleUseAlternative"
            @update:clipSettings="handleClipSettings"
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
          :broll-fades="brollFades"
          :transitions="transitions"
          :tracks="tracks"
          :clip-settings="clipSettings"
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
          @broll-fade="handleBrollClipFade"
          @drop-asset="handleDropAsset"
          @drop-files="handleDrop"
          @drag-over="isDraggingOver = $event"
          @upload-aroll="triggerUploadARoll"
          @split="handleSplitSelection"
          @trim-front="handleTrimSelection('front')"
          @trim-back="handleTrimSelection('back')"
          @apply-transition="handleApplyTransition"
          @delete="handleDeleteSelection(selectedClip?.edl_id)"
          @refresh="loadTimeline"
          @add-track="handleAddTrack"
          @patch-track="handlePatchTrack"
          @delete-track="handleDeleteTrack"
          @move-clip-track="handleMoveClipTrack"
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
      :song-duration="Math.max(1, Number(generateWindowSpan.end) || Number(arollMedia?.duration) || 60)"
      :max-clips="brollMaxClips"
      :min-clip-duration="brollMinClipDuration"
      :max-clip-duration="brollMaxClipDuration"
      :mode="brollMode"
      :reusable-theme="reusableBrollTheme"
      :force-new-theme="brollForceNewTheme"
      :conflict="brollConflict"
      :undo-token="brollUndoToken"
      :is-undoing="isUndoingBroll"
      :progress="brollProgress"
      :stage="brollStage"
      :has-audio-clips="hasAudioClips"
      :window-count="generateAudioWindows.length"
      :used-audio-duration="generateWindowSpan.totalDuration"
      :range-truncated="brollRangeTruncated"
      :transcription-cached="Boolean(audioAnalysis?.cached)"
      :estimate-seconds="Number(audioAnalysis?.estimated_seconds) || 0"
      :estimate-source="audioAnalysis?.estimate_source || 'config'"
      @close="closeBrollModal"
      @submit="submitAutoBroll()"
      @generate-next="handleGenerateNextRange"
      @resolve-conflict="resolveBrollConflict"
      @cancel-conflict="cancelBrollConflict"
      @cancel="cancelBrollGeneration"
      @undo="handleUndoBroll"
      @move-to-v1="handleMoveAutoBrollToV1"
      @update:aspectRatio="brollAspectRatio = $event"
      @update:duration="brollDuration = $event"
      @update:contextHint="brollContextHint = $event"
      @update:rangeStart="brollRangeStart = $event; brollRangeTruncated = false"
      @update:rangeEnd="brollRangeEnd = $event; brollRangeTruncated = false"
      @update:maxClips="brollMaxClips = $event"
      @update:minClipDuration="brollMinClipDuration = $event"
      @update:maxClipDuration="brollMaxClipDuration = $event"
      @update:mode="brollMode = $event"
      @update:forceNewTheme="brollForceNewTheme = $event"
      @file-selected="brollFile = $event"
      @clear-file="brollFile = null"
    />

    <AutoSubtitleDialog
      :open="isAutoSubtitleOpen"
      :project-id="projectId"
      :song-duration="Math.max(1, Number(arollMedia?.duration) || 0)"
      :audio-windows="generateAudioWindows"
      @close="closeAutoSubtitle"
      @apply="handleApplySubtitles"
    />

    <ExportDialog
      :open="isExportDialogOpen"
      :project-id="projectId"
      :project-name="project?.project_name || ''"
      :before-export="() => flushEditorState(api)"
      @close="isExportDialogOpen = false"
      @export-timeline="handleExportTimeline"
    />
  </div>
</template>
