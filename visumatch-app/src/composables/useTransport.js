import { ref } from 'vue'
import { clamp } from '../utils/time'

const MIN_CLIP_LENGTH = 0.05

export function useTransport({
  getAudioEl,
  getArollVideoEl,
  getBrollVideoEl,
  audioClips,
  timeline,
  duration,
  brollFades,
  hasAudioAroll,
  brollUrlFor,
  graph,
}) {
  const currentTime = ref(0)
  const isPlaying = ref(false)
  const activeBroll = ref(null)
  const videoOpacity = ref(1)

  let rafId = null
  let lastTs = 0
  let lastAudioClipId = null
  let pendingMasterSeek = null
  let pendingVideoSeek = null
  let boundMasterEl = null
  let boundArollVideoEl = null
  const brokenBroll = new Map()

  const clipLength = (clip) =>
    Math.max(
      MIN_CLIP_LENGTH,
      (Number(clip.offsetEnd) || 0) - (Number(clip.offsetStart) || 0),
    )

  const clipEnd = (clip) => (Number(clip.start) || 0) + clipLength(clip)

  const sourceTime = (clip, time) =>
    (Number(clip.offsetStart) || 0) + ((Number(time) || 0) - (Number(clip.start) || 0))

  const clipVolume = (clip) => {
    const raw = Number(clip.volume ?? 1)
    if (!Number.isFinite(raw)) return 1
    return clamp(raw > 2 ? raw / 100 : raw, 0, 2)
  }

  const gainBase = (clip) => (clip.muted ? 0 : clipVolume(clip))

  const audioClipAt = (time) => {
    const clips = audioClips.value || []
    return (
      clips.find(
        (clip) => time >= clip.start - 0.001 && time < clipEnd(clip) - 0.001,
      ) || null
    )
  }

  const brollAt = (time) =>
    (timeline.value || []).find(
      (clip) => time >= clip.start_pos - 0.001 && time < clip.end_pos - 0.001,
    ) || null

  const nextAudioClip = (clip) =>
    (audioClips.value || [])
      .filter((item) => item.id !== clip.id && item.start >= clipEnd(clip) - 0.05)
      .sort((a, b) => a.start - b.start)[0] || null

  const envelope = (clip, time) => {
    const length = clipLength(clip)
    const position = clamp(time - clip.start, 0, length)
    const base = gainBase(clip)
    let value = base
    const fadeIn = Number(clip.fadeIn) || 0
    const fadeOut = Number(clip.fadeOut) || 0
    if (fadeIn > 0 && position < fadeIn) {
      value = Math.min(value, base * (position / fadeIn))
    }
    if (fadeOut > 0 && length - position < fadeOut) {
      value = Math.min(value, base * ((length - position) / fadeOut))
    }
    return clamp(value, 0, 2)
  }

  const bindMaster = (element) => {
    if (!element || boundMasterEl === element) return
    boundMasterEl = element
    element.addEventListener('loadedmetadata', () => {
      if (pendingMasterSeek != null) {
        try {
          element.currentTime = pendingMasterSeek
        } catch {
          // metadata not ready
        }
        pendingMasterSeek = null
      }
      if (isPlaying.value) {
        element.play()?.catch?.(() => undefined)
      }
    })
  }

  const bindArollVideo = (element) => {
    if (!element || boundArollVideoEl === element) return
    boundArollVideoEl = element
    element.muted = true
  }

  const bindVideo = (element) => {
    if (!element) return
    element.muted = true
    if (element.dataset.visumatchBound === '1') return
    element.dataset.visumatchBound = '1'
    element.addEventListener('loadedmetadata', () => {
      if (pendingVideoSeek != null) {
        try {
          element.currentTime = pendingVideoSeek
        } catch {
          // metadata not ready
        }
        pendingVideoSeek = null
      }
      if (isPlaying.value) {
        element.play()?.catch?.(() => undefined)
      }
    })
    element.addEventListener('error', () => {
      const clip = activeBroll.value
      if (clip) {
        brokenBroll.set(clip.edl_id, element.dataset.visumatchSrc || element.src)
      }
      activeBroll.value = null
      try {
        element.pause()
      } catch {
        // ignore
      }
    })
  }

  const scheduleGain = () => {
    const element = getAudioEl()
    const clip = audioClipAt(currentTime.value)

    if (graph.isReady()) {
      if (element) {
        element.volume = 1
        element.muted = false
      }
      if (!clip) {
        graph.setNow(0)
        return
      }
      const length = clipLength(clip)
      const position = clamp(currentTime.value - clip.start, 0, length)
      const base = gainBase(clip)
      const fadeIn = Number(clip.fadeIn) || 0
      const fadeOut = Number(clip.fadeOut) || 0
      const effectiveFadeIn = Math.min(fadeIn, Math.max(0, length - fadeOut))
      const points = [{ value: envelope(clip, currentTime.value), at: 0 }]

      if (effectiveFadeIn > 0 && position < effectiveFadeIn) {
        points.push({ value: base, at: effectiveFadeIn - position })
      }
      if (fadeOut > 0) {
        const fadeStart = length - fadeOut
        if (position < fadeStart) {
          points.push({ value: base, at: fadeStart - position })
          points.push({ value: 0, at: length - position })
        } else {
          points.push({ value: 0, at: length - position })
        }
      }
      if (points.length === 1) {
        points.push({ value: base, at: 0.02 })
      }
      graph.schedule(points)
      return
    }

    if (element) {
      element.muted = clip ? Boolean(clip.muted) : false
      element.volume = clip ? clamp(envelope(clip, currentTime.value), 0, 1) : 0
    }
  }

  const applyFallbackGain = () => {
    const element = getAudioEl()
    if (!element) return
    const clip = audioClipAt(currentTime.value)
    element.muted = clip ? Boolean(clip.muted) : false
    element.volume = clip ? clamp(envelope(clip, currentTime.value), 0, 1) : 0
  }

  const startMasterAt = (time, shouldPlay) => {
    const element = getAudioEl()
    const clip = audioClipAt(time)

    if (!element || !clip) {
      lastAudioClipId = null
      try {
        element?.pause()
      } catch {
        // ignore
      }
      if (graph.isReady()) graph.setNow(0)
      return
    }

    bindMaster(element)
    lastAudioClipId = clip.id
    const target = sourceTime(clip, time)
    const src = clip.src || null

    if (src && element.src !== src && element.dataset.visumatchSrc !== src) {
      element.dataset.visumatchSrc = src
      pendingMasterSeek = target
      element.src = src
      element.load()
    } else if (element.readyState === 0) {
      pendingMasterSeek = target
    } else if (Math.abs(element.currentTime - target) > 0.06) {
      try {
        element.currentTime = target
      } catch {
        // metadata not ready
      }
    }

    if (shouldPlay) {
      graph.ensure(element)
      graph.resume()
      element.play()?.catch?.(() => undefined)
    }
  }

  const syncBroll = () => {
    const element = getBrollVideoEl()
    if (!element) {
      activeBroll.value = null
      return
    }
    bindVideo(element)

    const clip = brollAt(currentTime.value)
    if (!clip) {
      activeBroll.value = null
      if (!element.paused) element.pause()
      return
    }

    const url = brollUrlFor(clip)
    if (!url) {
      activeBroll.value = null
      if (!element.paused) element.pause()
      return
    }

    // A failed clip is skipped until its source URL changes (e.g. regenerate).
    if (brokenBroll.get(clip.edl_id) === url) {
      activeBroll.value = null
      if (!element.paused) element.pause()
      return
    }
    if (brokenBroll.has(clip.edl_id)) {
      brokenBroll.delete(clip.edl_id)
    }

    activeBroll.value = clip
    element.muted = true

    const local = clamp(
      currentTime.value - clip.start_pos,
      0,
      Math.max(0, clip.end_pos - clip.start_pos),
    )

    if (element.dataset.visumatchSrc !== url) {
      element.dataset.visumatchSrc = url
      pendingVideoSeek = local
      element.src = url
      element.load()
    } else if (
      element.readyState >= 1 &&
      Math.abs(element.currentTime - local) > 0.35
    ) {
      element.currentTime = local
    }

    if (isPlaying.value) {
      if (element.paused) element.play()?.catch?.(() => undefined)
    } else if (!element.paused) {
      element.pause()
    }
  }

  const syncArollVideo = () => {
    const element = getArollVideoEl()
    if (!element) return
    bindArollVideo(element)
    if (hasAudioAroll.value) return

    if (activeBroll.value) {
      if (!element.paused) element.pause()
      return
    }

    if (
      element.readyState >= 1 &&
      Math.abs(element.currentTime - currentTime.value) > 0.35
    ) {
      try {
        element.currentTime = currentTime.value
      } catch {
        // metadata not ready
      }
    }

    if (isPlaying.value) {
      if (element.paused) element.play()?.catch?.(() => undefined)
    } else if (!element.paused) {
      element.pause()
    }
  }

  const updateOpacity = () => {
    const clip = activeBroll.value
    if (!clip) {
      videoOpacity.value = 1
      return
    }
    const fades = brollFades.value?.[clip.edl_id] || {}
    const length = Math.max(0.001, clip.end_pos - clip.start_pos)
    const local = clamp(currentTime.value - clip.start_pos, 0, length)
    let value = 1
    if (fades.fadeIn > 0 && local < fades.fadeIn) {
      value = Math.min(value, local / fades.fadeIn)
    }
    if (fades.fadeOut > 0 && length - local < fades.fadeOut) {
      value = Math.min(value, (length - local) / fades.fadeOut)
    }
    videoOpacity.value = clamp(value, 0, 1)
  }

  const stopLoop = () => {
    if (rafId != null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
  }

  const tick = (dt) => {
    const total = Math.max(duration.value || 0, 0.1)
    const element = getAudioEl()
    const clip = audioClipAt(currentTime.value)

    if (element && clip && !element.paused && element.readyState >= 2) {
      if (element.currentTime >= (Number(clip.offsetEnd) || 0) - 0.04) {
        const next = nextAudioClip(clip)
        if (next) {
          currentTime.value = next.start
          startMasterAt(next.start, true)
          scheduleGain()
        } else {
          element.pause()
          lastAudioClipId = null
          currentTime.value = clipEnd(clip)
          if (graph.isReady()) graph.setNow(0)
        }
      } else {
        const mapped = clip.start + (element.currentTime - clip.offsetStart)
        currentTime.value = clamp(mapped, clip.start, clipEnd(clip))
      }
    } else {
      currentTime.value = Math.min(currentTime.value + dt, total)
      const entering = audioClipAt(currentTime.value)
      if (element && entering && entering.id !== lastAudioClipId) {
        startMasterAt(currentTime.value, true)
        scheduleGain()
      } else if (!entering && lastAudioClipId) {
        lastAudioClipId = null
        try {
          element?.pause()
        } catch {
          // ignore
        }
        if (graph.isReady()) graph.setNow(0)
      }
    }

    if (currentTime.value >= total - 0.02) {
      currentTime.value = total
      pause()
      return
    }

    syncBroll()
    syncArollVideo()
    updateOpacity()
    if (!graph.isReady()) applyFallbackGain()
  }

  const startLoop = () => {
    stopLoop()
    lastTs = performance.now()
    const step = (timestamp) => {
      if (!isPlaying.value) return
      const dt = Math.min(0.25, (timestamp - lastTs) / 1000)
      lastTs = timestamp
      tick(dt)
      if (isPlaying.value) {
        rafId = requestAnimationFrame(step)
      }
    }
    rafId = requestAnimationFrame(step)
  }

  const play = () => {
    if (isPlaying.value) return
    const total = duration.value || 0
    if (!total) return
    if (currentTime.value >= total - 0.02) {
      currentTime.value = 0
    }
    const audio = getAudioEl()
    if (audio) {
      graph.ensure(audio)
      graph.resume()
    }
    isPlaying.value = true
    startMasterAt(currentTime.value, true)
    syncBroll()
    syncArollVideo()
    scheduleGain()
    updateOpacity()
    startLoop()
  }

  const pause = () => {
    isPlaying.value = false
    stopLoop()
    try {
      getAudioEl()?.pause()
    } catch {
      // ignore
    }
    try {
      getArollVideoEl()?.pause()
    } catch {
      // ignore
    }
    try {
      getBrollVideoEl()?.pause()
    } catch {
      // ignore
    }
    if (graph.isReady()) graph.setNow(0)
  }

  const toggle = () => {
    if (isPlaying.value) {
      pause()
    } else {
      play()
    }
  }

  const seek = (time) => {
    const target = clamp(Number(time) || 0, 0, duration.value || 0)
    currentTime.value = target
    startMasterAt(target, isPlaying.value)
    syncBroll()
    syncArollVideo()
    scheduleGain()
    updateOpacity()
  }

  const rewind = () => seek(0)

  const refresh = () => {
    scheduleGain()
    if (!isPlaying.value) {
      syncBroll()
      syncArollVideo()
      updateOpacity()
    }
  }

  const dispose = () => {
    stopLoop()
    isPlaying.value = false
    try {
      getAudioEl()?.pause()
    } catch {
      // ignore
    }
    try {
      getArollVideoEl()?.pause()
    } catch {
      // ignore
    }
    try {
      getBrollVideoEl()?.pause()
    } catch {
      // ignore
    }
  }

  return {
    currentTime,
    isPlaying,
    activeBroll,
    videoOpacity,
    play,
    pause,
    toggle,
    seek,
    rewind,
    refresh,
    syncBroll,
    dispose,
  }
}
