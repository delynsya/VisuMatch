import { ref } from 'vue'
import { clamp } from '../utils/time'
import { DEFAULT_TEXT_PRESET, textPresetStyle } from '../utils/textOverlay'
import { normalizeTransition } from '../utils/transitions'

const STORAGE_PREFIX = 'visumatch.editor.v1'
const STATE_VERSION = 4
const MIN_AUDIO_LENGTH = 0.2
const MIN_TEXT_LENGTH = 0.2
const MAX_TEXT_LENGTH = 500
const DEFAULT_VIDEO_TRACK_ID = 'V1'

const storageKey = (projectId) => `${STORAGE_PREFIX}.${projectId}`

const TEXT_TRACK_DEFAULT = { id: 'T1', kind: 'text', name: 'T1', order: 0, hidden: false, locked: false }
const AUDIO_TRACK_DEFAULT = { id: 'A1', kind: 'audio', name: 'A1', order: 0, hidden: false, locked: false }

// Only V1 exists by default. V2+ is created on demand (user "Tambah track" or
// "Tambahkan di track lain"), or when loading a project whose clips reference it.
const defaultTracks = () => [
  { id: 'V1', kind: 'video', name: 'V1', order: 1, hidden: false, locked: false },
  { ...TEXT_TRACK_DEFAULT },
  { ...AUDIO_TRACK_DEFAULT },
]

let clipCounter = 0
const nextClipId = () => {
  clipCounter += 1
  return `a-${Date.now().toString(36)}-${clipCounter}`
}

let textCounter = 0
const nextTextId = () => {
  textCounter += 1
  return `t-${Date.now().toString(36)}-${textCounter}`
}

const round = (value) => Math.round(value * 1000) / 1000

const numberOr = (value, fallback) => {
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

const textAlignOf = (value) =>
  value === 'left' || value === 'right' ? value : 'center'

const TRACK_KINDS = new Set(['video', 'text', 'audio'])

const sanitizeTrack = (track, index) => {
  const fallbackId = `V${index + 1}`
  const id = String(track?.id || fallbackId).slice(0, 10)
  return {
    id,
    kind: TRACK_KINDS.has(track?.kind) ? track.kind : 'video',
    name: String(track?.name || id).slice(0, 20),
    order: Number.isFinite(Number(track?.order)) ? Number(track.order) : index + 1,
    hidden: Boolean(track?.hidden),
    locked: Boolean(track?.locked),
  }
}

const sanitizeClipSettings = (value) => ({
  x: clamp(numberOr(value?.x, 50), 0, 100),
  y: clamp(numberOr(value?.y, 50), 0, 100),
  scale: clamp(numberOr(value?.scale, 1), 0.1, 2),
  opacity: clamp(numberOr(value?.opacity, 1), 0, 1),
})

const normalizeVolume = (value) => {
  const raw = Number(value ?? 1)
  if (!Number.isFinite(raw)) return 1
  return clamp(raw > 2 ? raw / 100 : raw, 0, 2)
}

const clipLength = (clip) =>
  Math.max(MIN_AUDIO_LENGTH, Number(clip.offsetEnd) - Number(clip.offsetStart))

export function useEditorState() {
  const audioClips = ref([])
  const brollFades = ref({})
  const textClips = ref([])
  const tracks = ref(defaultTracks())
  const clipSettings = ref({})
  const transitions = ref({})
  // Generate/subtitle sessions and the dismissed "audio changed" fingerprint.
  // These live in the same editor state file as the clips (no schema change and
  // no STATE_VERSION bump), so old projects without them simply have no banner.
  const brollSession = ref(null)
  const subtitleSession = ref(null)
  // Global B-roll visual theme bound to the audio-window fingerprint, so a
  // second generate on the same audio reuses the same theme (no schema change).
  const brollTheme = ref(null)
  const dismissedAudioFingerprint = ref(null)
  let currentProjectId = null
  let currentMediaId = null
  let saveTimer = null
  let initialized = false

  const sanitizeClip = (clip, fallbackName) => {
    const start = Math.max(0, Number(clip.start) || 0)

    let offsetStart = Number(clip.offsetStart)
    if (!Number.isFinite(offsetStart)) offsetStart = Number(clip.sourceIn) || 0
    offsetStart = Math.max(0, offsetStart)

    let offsetEnd = Number(clip.offsetEnd)
    if (!Number.isFinite(offsetEnd)) offsetEnd = Number(clip.sourceOut)
    if (!Number.isFinite(offsetEnd)) {
      const legacyEnd = Number(clip.end)
      offsetEnd = Number.isFinite(legacyEnd)
        ? offsetStart + Math.max(MIN_AUDIO_LENGTH, legacyEnd - start)
        : offsetStart + MIN_AUDIO_LENGTH
    }

    const sourceDuration = Math.max(
      MIN_AUDIO_LENGTH,
      Number(clip.sourceDuration) || Math.max(offsetEnd, offsetStart + MIN_AUDIO_LENGTH),
    )
    offsetStart = clamp(offsetStart, 0, Math.max(0, sourceDuration - MIN_AUDIO_LENGTH))
    offsetEnd = clamp(offsetEnd, offsetStart + MIN_AUDIO_LENGTH, sourceDuration)

    const length = Math.max(MIN_AUDIO_LENGTH, offsetEnd - offsetStart)
    const end = start + length

    return {
      id: clip.id || nextClipId(),
      mediaId: clip.mediaId ?? null,
      name: clip.name || fallbackName || 'Audio',
      src: clip.src || null,
      sourceDuration: round(sourceDuration),
      start: round(start),
      offsetStart: round(offsetStart),
      offsetEnd: round(offsetEnd),
      end: round(end),
      sourceIn: round(offsetStart),
      sourceOut: round(offsetEnd),
      volume: round(normalizeVolume(clip.volume)),
      muted: Boolean(clip.muted),
      fadeIn: clamp(Number(clip.fadeIn) || 0, 0, Math.min(5, length)),
      fadeOut: clamp(Number(clip.fadeOut) || 0, 0, Math.min(5, length)),
    }
  }

  const sanitizeTextClip = (clip) => {
    const preset = textPresetStyle(clip.preset || DEFAULT_TEXT_PRESET)
    const start = Math.max(0, numberOr(clip.start, 0))
    const duration = Math.max(
      MIN_TEXT_LENGTH,
      numberOr(clip.duration, numberOr(clip.end, start + 3) - start),
    )
    const end = start + duration
    return {
      id: clip.id || nextTextId(),
      kind: 'text',
      text: String(clip.text ?? '').slice(0, MAX_TEXT_LENGTH),
      preset: clip.preset || DEFAULT_TEXT_PRESET,
      start: round(start),
      duration: round(duration),
      end: round(end),
      x: clamp(numberOr(clip.x, preset.x), 0, 100),
      y: clamp(numberOr(clip.y, preset.y), 0, 100),
      font: clip.font || preset.font,
      fontSize: clamp(numberOr(clip.fontSize, preset.fontSize), 1, 40),
      color: clip.color || preset.color,
      bold: clip.bold ?? preset.bold,
      background: clip.background ?? preset.background,
      backgroundColor: clip.backgroundColor || preset.backgroundColor,
      backgroundOpacity: clamp(
        numberOr(clip.backgroundOpacity, preset.backgroundOpacity),
        0,
        1,
      ),
      align: textAlignOf(clip.align || preset.align),
      fadeIn: clamp(numberOr(clip.fadeIn, preset.fadeIn), 0, Math.min(5, duration)),
      fadeOut: clamp(numberOr(clip.fadeOut, preset.fadeOut), 0, Math.min(5, duration)),
    }
  }

  const defaultAudioClip = (arollMedia, src) => {
    const duration = Number(arollMedia?.duration) || 0
    if (duration <= 0) return null
    return sanitizeClip(
      {
        id: 'a-main',
        mediaId: arollMedia?.media_id ?? null,
        name: arollMedia?.file_name || 'Audio A-Roll',
        src: src || null,
        sourceDuration: round(duration),
        start: 0,
        offsetStart: 0,
        offsetEnd: round(duration),
        volume: 1,
        muted: false,
        fadeIn: 0,
        fadeOut: 0,
      },
      arollMedia?.file_name,
    )
  }

  const initFromMedia = (arollMedia, src) => {
    if (initialized) return
    const duration = Number(arollMedia?.duration) || 0
    if (duration <= 0) return
    if (audioClips.value.length === 0) {
      const clip = defaultAudioClip(arollMedia, src)
      if (clip) audioClips.value = [clip]
    }
    initialized = true
  }

  const applyState = (state, arollMedia, src) => {
    if (!state) return
    const name = arollMedia?.file_name || 'Audio A-Roll'
    const mediaId = arollMedia?.media_id ?? null
    if (Array.isArray(state.audioClips)) {
      const isLegacyEmpty =
        state.version !== STATE_VERSION && state.audioClips.length === 0
      if (!isLegacyEmpty) {
        audioClips.value = state.audioClips.map((clip) => {
          const sourceDuration =
            clip.sourceDuration ||
            (mediaId != null && clip.mediaId === mediaId ? arollMedia?.duration : undefined)
          return sanitizeClip(
            { ...clip, src: clip.src || src, sourceDuration },
            name,
          )
        })
        initialized = true
      }
    }
    if (state.brollFades && typeof state.brollFades === 'object') {
      const next = {}
      Object.entries(state.brollFades).forEach(([key, value]) => {
        next[key] = {
          fadeIn: Math.max(0, Number(value?.fadeIn) || 0),
          fadeOut: Math.max(0, Number(value?.fadeOut) || 0),
        }
      })
      brollFades.value = next
    }
    if (Array.isArray(state.textClips)) {
      textClips.value = state.textClips.map((clip) => sanitizeTextClip(clip))
    }
    if (Array.isArray(state.tracks) && state.tracks.length > 0) {
      const sanitized = state.tracks.map((track, index) => sanitizeTrack(track, index))
      const hasText = sanitized.some((track) => track.kind === 'text')
      const hasAudio = sanitized.some((track) => track.kind === 'audio')
      if (!hasText) sanitized.push({ ...TEXT_TRACK_DEFAULT })
      if (!hasAudio) sanitized.push({ ...AUDIO_TRACK_DEFAULT })
      tracks.value = sanitized
    } else {
      tracks.value = defaultTracks()
    }
    if (state.clipSettings && typeof state.clipSettings === 'object') {
      const next = {}
      Object.entries(state.clipSettings).forEach(([key, value]) => {
        next[key] = sanitizeClipSettings(value)
      })
      clipSettings.value = next
    } else {
      clipSettings.value = {}
    }
    if (state.transitions && typeof state.transitions === 'object') {
      const next = {}
      Object.entries(state.transitions).forEach(([key, value]) => {
        const normalized = normalizeTransition(value)
        if (normalized) next[key] = normalized
      })
      transitions.value = next
    } else {
      transitions.value = {}
    }
    // Optional sessions (added after STATE_VERSION 4). Old state simply has
    // none, so no banner is shown and nothing is lost.
    brollSession.value =
      state.brollSession && typeof state.brollSession === 'object'
        ? { ...state.brollSession }
        : null
    subtitleSession.value =
      state.subtitleSession && typeof state.subtitleSession === 'object'
        ? { ...state.subtitleSession }
        : null
    brollTheme.value =
      state.brollTheme &&
      typeof state.brollTheme === 'object' &&
      typeof state.brollTheme.theme === 'string'
        ? { ...state.brollTheme }
        : null
    dismissedAudioFingerprint.value =
      typeof state.dismissedAudioFingerprint === 'string'
        ? state.dismissedAudioFingerprint
        : null
  }

  const refreshClipSrc = (arollMedia, src) => {
    if (!arollMedia || !src) return
    const mediaId = arollMedia.media_id ?? null
    audioClips.value = audioClips.value.map((clip) => {
      if (clip.mediaId == null || clip.mediaId !== mediaId) return clip
      if (clip.src === src && clip.sourceDuration === arollMedia.duration) return clip
      return sanitizeClip(
        {
          ...clip,
          src,
          sourceDuration: clip.sourceDuration || arollMedia.duration,
        },
        clip.name,
      )
    })
  }

  const serialize = () => ({
    version: STATE_VERSION,
    audioClips: audioClips.value,
    brollFades: brollFades.value,
    textClips: textClips.value,
    tracks: tracks.value,
    clipSettings: clipSettings.value,
    transitions: transitions.value,
    brollSession: brollSession.value,
    subtitleSession: subtitleSession.value,
    brollTheme: brollTheme.value,
    dismissedAudioFingerprint: dismissedAudioFingerprint.value,
  })

  const setBrollSession = (session, api) => {
    brollSession.value =
      session && typeof session === 'object' ? { ...session } : null
    schedulePersist(api)
  }

  const setBrollTheme = (session, api) => {
    brollTheme.value =
      session && typeof session === 'object' ? { ...session } : null
    schedulePersist(api)
  }

  const setSubtitleSession = (session, api) => {
    subtitleSession.value =
      session && typeof session === 'object' ? { ...session } : null
    schedulePersist(api)
  }

  const setDismissedAudioFingerprint = (fingerprint, api) => {
    dismissedAudioFingerprint.value = fingerprint ? String(fingerprint) : null
    schedulePersist(api)
  }

  const persistLocal = () => {
    if (!currentProjectId) return
    try {
      localStorage.setItem(storageKey(currentProjectId), JSON.stringify(serialize()))
    } catch {
      // storage unavailable
    }
  }

  const schedulePersist = (api) => {
    persistLocal()
    if (!currentProjectId || !api?.saveEditorState) return
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      api
        .saveEditorState(currentProjectId, serialize())
        .catch(() => undefined)
    }, 700)
  }

  const nextVideoTrackId = () => {
    let max = 0
    tracks.value
      .filter((track) => track.kind === 'video')
      .forEach((track) => {
        const match = /^V(\d+)$/.exec(track.id)
        if (match) max = Math.max(max, Number(match[1]))
      })
    return `V${max + 1}`
  }

  const addTrack = (api) => {
    const videoTracks = tracks.value.filter((track) => track.kind === 'video')
    const maxOrder = videoTracks.reduce((acc, track) => Math.max(acc, track.order), 0)
    const id = nextVideoTrackId()
    const track = {
      id,
      kind: 'video',
      name: id,
      order: maxOrder + 1,
      hidden: false,
      locked: false,
    }
    tracks.value = [...tracks.value, track]
    schedulePersist(api)
    return track
  }

  const updateTrack = (id, patch, api) => {
    if (!id) return
    tracks.value = tracks.value.map((track) =>
      track.id === id ? sanitizeTrack({ ...track, ...patch }, 0) : track,
    )
    schedulePersist(api)
  }

  const removeTrack = (id, api) => {
    const track = tracks.value.find((item) => item.id === id)
    if (!track) return { ok: false, reason: 'not_found' }
    const sameKind = tracks.value.filter((item) => item.kind === track.kind)
    if (sameKind.length <= 1) return { ok: false, reason: 'last_track' }

    tracks.value = tracks.value.filter((item) => item.id !== id)
    if (track.kind === 'text') {
      textClips.value = []
    } else if (track.kind === 'audio') {
      audioClips.value = []
    }
    schedulePersist(api)
    return { ok: true, kind: track.kind }
  }

  const ensureVideoTracks = (trackLayers, api) => {
    const ids = (trackLayers || [])
      .map((value) => String(value || DEFAULT_VIDEO_TRACK_ID))
      .filter(Boolean)
    const existing = new Set(
      tracks.value.filter((track) => track.kind === 'video').map((track) => track.id),
    )
    const missing = Array.from(new Set(ids)).filter((id) => !existing.has(id))
    if (missing.length === 0) return

    let maxOrder = tracks.value
      .filter((track) => track.kind === 'video')
      .reduce((acc, track) => Math.max(acc, track.order), 0)
    const added = missing.map((id) => {
      maxOrder += 1
      return { id, kind: 'video', name: id, order: maxOrder, hidden: false, locked: false }
    })
    tracks.value = [...tracks.value, ...added]
    schedulePersist(api)
  }

  const getClipSettings = (edlId) =>
    clipSettings.value[edlId] || sanitizeClipSettings(null)

  const setClipSettings = (edlId, patch, api) => {
    if (edlId == null) return
    clipSettings.value = {
      ...clipSettings.value,
      [edlId]: sanitizeClipSettings({ ...getClipSettings(edlId), ...patch }),
    }
    schedulePersist(api)
  }

  const copyClipSettings = (fromId, toId, api) => {
    if (fromId == null || toId == null) return
    const source = clipSettings.value[fromId]
    if (!source) return
    clipSettings.value = {
      ...clipSettings.value,
      [toId]: sanitizeClipSettings(source),
    }
    schedulePersist(api)
  }

  const load = async (projectId, arollMedia, api, src) => {
    currentProjectId = projectId
    try {
      const raw = localStorage.getItem(storageKey(projectId))
      if (raw) applyState(JSON.parse(raw), arollMedia, src)
    } catch {
      // ignore corrupt storage
    }

    if (api?.getEditorState) {
      try {
        const res = await api.getEditorState(projectId)
        if (res?.state) applyState(res.state, arollMedia, src)
      } catch {
        // backend endpoint optional
      }
    }

    initFromMedia(arollMedia, src)
    refreshClipSrc(arollMedia, src)
    currentMediaId = arollMedia?.media_id ?? null
  }

  const syncMedia = (arollMedia, src) => {
    const duration = Number(arollMedia?.duration) || 0
    const mediaId = arollMedia?.media_id ?? null
    if (duration <= 0) return

    const isNewMedia = mediaId !== currentMediaId
    currentMediaId = mediaId

    if (isNewMedia) {
      const clip = defaultAudioClip(arollMedia, src)
      audioClips.value = clip ? [clip] : []
      initialized = true
      return
    }

    const hasClipForMedia = audioClips.value.some(
      (clip) => clip.mediaId != null && clip.mediaId === mediaId,
    )
    if (!hasClipForMedia && !initialized) {
      const clip = defaultAudioClip(arollMedia, src)
      audioClips.value = clip ? [clip] : []
      initialized = true
    }
    refreshClipSrc(arollMedia, src)
  }

  const updateAudioClip = (id, patch, api) => {
    audioClips.value = audioClips.value.map((clip) => {
      if (clip.id !== id) return clip
      const next = { ...clip, ...patch }
      if (patch.end != null && patch.offsetEnd == null) {
        next.offsetEnd = Number(next.offsetStart) + (Number(patch.end) - Number(next.start))
      }
      return sanitizeClip(next, clip.name)
    })
    schedulePersist(api)
  }

  const splitAudioClip = (id, at, api) => {
    const clip = audioClips.value.find((item) => item.id === id)
    if (!clip) return null
    const end = clip.start + clipLength(clip)
    const time = round(clamp(at, clip.start + MIN_AUDIO_LENGTH, end - MIN_AUDIO_LENGTH))
    if (time <= clip.start || time >= end) return null
    const offset = time - clip.start
    const left = sanitizeClip(
      {
        ...clip,
        offsetEnd: round(clip.offsetStart + offset),
        fadeOut: 0,
      },
      clip.name,
    )
    const right = sanitizeClip(
      {
        ...clip,
        id: nextClipId(),
        start: time,
        offsetStart: round(clip.offsetStart + offset),
        fadeIn: 0,
      },
      clip.name,
    )
    audioClips.value = audioClips.value
      .flatMap((item) => (item.id === id ? [left, right] : [item]))
      .sort((a, b) => a.start - b.start)
    schedulePersist(api)
    return right
  }

  const trimAudioClipFront = (id, at, api) => {
    const clip = audioClips.value.find((item) => item.id === id)
    if (!clip) return null
    const end = clip.start + clipLength(clip)
    const time = round(at)
    if (time <= clip.start + MIN_AUDIO_LENGTH || time >= end - MIN_AUDIO_LENGTH) {
      return null
    }
    let updated = null
    audioClips.value = audioClips.value.map((item) => {
      if (item.id !== id) return item
      const offsetStart = round(item.offsetStart + (time - item.start))
      updated = sanitizeClip(
        {
          ...item,
          start: time,
          offsetStart,
          fadeIn: 0,
        },
        item.name,
      )
      return updated
    })
    schedulePersist(api)
    return updated
  }

  const trimAudioClipBack = (id, at, api) => {
    const clip = audioClips.value.find((item) => item.id === id)
    if (!clip) return null
    const end = clip.start + clipLength(clip)
    const time = round(at)
    if (time <= clip.start + MIN_AUDIO_LENGTH || time >= end - MIN_AUDIO_LENGTH) {
      return null
    }
    let updated = null
    audioClips.value = audioClips.value.map((item) => {
      if (item.id !== id) return item
      updated = sanitizeClip(
        {
          ...item,
          offsetEnd: round(item.offsetStart + (time - item.start)),
          fadeOut: 0,
        },
        item.name,
      )
      return updated
    })
    schedulePersist(api)
    return updated
  }

  const deleteAudioClip = (id, api) => {
    audioClips.value = audioClips.value.filter((clip) => clip.id !== id)
    schedulePersist(api)
  }

  const addTextClip = (clip, api) => {
    const next = sanitizeTextClip(clip)
    textClips.value = [...textClips.value, next].sort((a, b) => a.start - b.start)
    schedulePersist(api)
    return next
  }

  const updateTextClip = (id, patch, api) => {
    let updated = null
    textClips.value = textClips.value.map((clip) => {
      if (clip.id !== id) return clip
      const next = { ...clip, ...patch }
      if (patch.end != null && patch.duration == null) {
        next.duration = Number(patch.end) - Number(next.start)
      }
      updated = sanitizeTextClip(next)
      return updated
    })
    if (updated) {
      textClips.value = [...textClips.value].sort((a, b) => a.start - b.start)
      schedulePersist(api)
    }
    return updated
  }

  const splitTextClip = (id, at, api) => {
    const clip = textClips.value.find((item) => item.id === id)
    if (!clip) return null
    const time = round(
      clamp(at, clip.start + MIN_TEXT_LENGTH, clip.end - MIN_TEXT_LENGTH),
    )
    if (time <= clip.start || time >= clip.end) return null
    const left = sanitizeTextClip({
      ...clip,
      duration: round(time - clip.start),
      fadeOut: 0,
    })
    const right = sanitizeTextClip({
      ...clip,
      id: nextTextId(),
      start: time,
      duration: round(clip.end - time),
      fadeIn: 0,
    })
    textClips.value = textClips.value
      .flatMap((item) => (item.id === id ? [left, right] : [item]))
      .sort((a, b) => a.start - b.start)
    schedulePersist(api)
    return right
  }

  const trimTextClipFront = (id, at, api) => {
    const clip = textClips.value.find((item) => item.id === id)
    if (!clip) return null
    const time = round(at)
    if (time <= clip.start + MIN_TEXT_LENGTH || time >= clip.end - MIN_TEXT_LENGTH) {
      return null
    }
    let updated = null
    textClips.value = textClips.value.map((item) => {
      if (item.id !== id) return item
      updated = sanitizeTextClip({
        ...item,
        start: time,
        duration: round(item.end - time),
        fadeIn: 0,
      })
      return updated
    })
    schedulePersist(api)
    return updated
  }

  const trimTextClipBack = (id, at, api) => {
    const clip = textClips.value.find((item) => item.id === id)
    if (!clip) return null
    const time = round(at)
    if (time <= clip.start + MIN_TEXT_LENGTH || time >= clip.end - MIN_TEXT_LENGTH) {
      return null
    }
    let updated = null
    textClips.value = textClips.value.map((item) => {
      if (item.id !== id) return item
      updated = sanitizeTextClip({
        ...item,
        duration: round(time - item.start),
        fadeOut: 0,
      })
      return updated
    })
    schedulePersist(api)
    return updated
  }

  const deleteTextClip = (id, api) => {
    textClips.value = textClips.value.filter((clip) => clip.id !== id)
    schedulePersist(api)
  }

  const textClipAt = (time) =>
    textClips.value.find(
      (clip) => time >= clip.start - 0.001 && time < clip.end - 0.001,
    ) || null

  const setBrollFade = (edlId, key, value, api) => {
    if (!edlId) return
    const current = brollFades.value[edlId] || { fadeIn: 0, fadeOut: 0 }
    const next = {
      ...brollFades.value,
      [edlId]: {
        ...current,
        [key]: clamp(Number(value) || 0, 0, 5),
      },
    }
    brollFades.value = next
    schedulePersist(api)
  }

  const getBrollFade = (edlId) =>
    brollFades.value[edlId] || { fadeIn: 0, fadeOut: 0 }

  const getTransition = (edlId) =>
    edlId != null ? transitions.value[String(edlId)] || null : null

  const setTransition = (edlId, patch, api) => {
    if (edlId == null) return null
    const key = String(edlId)
    const normalized = normalizeTransition({
      ...(transitions.value[key] || {}),
      ...(patch || {}),
    })
    if (!normalized) return null
    transitions.value = { ...transitions.value, [key]: normalized }
    schedulePersist(api)
    return normalized
  }

  const removeTransition = (edlId, api) => {
    if (edlId == null) return
    const key = String(edlId)
    if (!transitions.value[key]) return
    const next = { ...transitions.value }
    delete next[key]
    transitions.value = next
    schedulePersist(api)
  }

  const audioClipAt = (time) =>
    audioClips.value.find(
      (clip) => time >= clip.start - 0.001 && time < clip.start + clipLength(clip) - 0.001,
    ) || null

  const flush = (api) => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    persistLocal()
    if (currentProjectId && api?.saveEditorState) {
      return api
        .saveEditorState(currentProjectId, serialize())
        .catch(() => undefined)
    }
    return Promise.resolve()
  }

  return {
    audioClips,
    brollFades,
    textClips,
    tracks,
    clipSettings,
    addTrack,
    updateTrack,
    removeTrack,
    ensureVideoTracks,
    getClipSettings,
    setClipSettings,
    copyClipSettings,
    initFromMedia,
    syncMedia,
    load,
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
    textClipAt,
    setBrollFade,
    getBrollFade,
    transitions,
    getTransition,
    setTransition,
    removeTransition,
    audioClipAt,
    brollSession,
    subtitleSession,
    brollTheme,
    dismissedAudioFingerprint,
    setBrollSession,
    setBrollTheme,
    setSubtitleSession,
    setDismissedAudioFingerprint,
    flush,
    serialize,
  }
}
