export const MIN_TRANSITION_DURATION = 0.2
export const MAX_TRANSITION_DURATION = 2

export const TRANSITION_PRESETS = [
  {
    key: 'fade',
    label: 'Fade / Dissolve',
    hint: 'Klip memudar halus ke klip berikutnya.',
    ffmpeg: 'fade',
  },
  {
    key: 'slide-left',
    label: 'Slide kiri',
    hint: 'Klip berikutnya masuk dari sisi kanan.',
    ffmpeg: 'slideleft',
  },
  {
    key: 'slide-right',
    label: 'Slide kanan',
    hint: 'Klip berikutnya masuk dari sisi kiri.',
    ffmpeg: 'slideright',
  },
  {
    key: 'zoom',
    label: 'Zoom',
    hint: 'Klip berikutnya memperbesar masuk ke frame.',
    ffmpeg: 'zoomin',
  },
  {
    key: 'wipe',
    label: 'Wipe',
    hint: 'Klip berikutnya menyapu dari kiri ke kanan.',
    ffmpeg: 'wipeleft',
  },
  {
    key: 'blur',
    label: 'Blur',
    hint: 'Perpindahan dengan blur lembut.',
    ffmpeg: 'hblur',
  },
]

export const DEFAULT_TRANSITION_TYPE = 'fade'

const PRESET_BY_KEY = new Map(TRANSITION_PRESETS.map((preset) => [preset.key, preset]))

export const clampNumber = (value, min, max) => {
  const num = Number(value)
  if (!Number.isFinite(num)) return min
  return Math.min(Math.max(num, min), max)
}

export const resolveTransitionPreset = (value) =>
  PRESET_BY_KEY.get(value) || PRESET_BY_KEY.get(DEFAULT_TRANSITION_TYPE)

export const normalizeTransition = (value) => {
  if (!value || typeof value !== 'object') return null
  const preset = PRESET_BY_KEY.get(value.type)
  if (!preset) return null
  const duration = Number(value.duration)
  return {
    type: preset.key,
    duration: clampNumber(
      Number.isFinite(duration) ? duration : 0.5,
      MIN_TRANSITION_DURATION,
      MAX_TRANSITION_DURATION,
    ),
  }
}

export const transitionLayerStyle = ({ type, progress, role }) => {
  const preset = resolveTransitionPreset(type)
  const p = clampNumber(progress, 0, 1)
  const outgoing = role === 'outgoing'
  const style = {}

  switch (preset.key) {
    case 'slide-left':
      style.transform = outgoing
        ? `translateX(${(-p * 100).toFixed(2)}%)`
        : `translateX(${((1 - p) * 100).toFixed(2)}%)`
      break
    case 'slide-right':
      style.transform = outgoing
        ? `translateX(${(p * 100).toFixed(2)}%)`
        : `translateX(${(-(1 - p) * 100).toFixed(2)}%)`
      break
    case 'zoom':
      style.transform = outgoing
        ? `scale(${(1 - 0.1 * p).toFixed(4)})`
        : `scale(${(1.2 - 0.2 * p).toFixed(4)})`
      style.opacity = outgoing ? 1 - p : Math.min(1, p * 1.4)
      break
    case 'wipe':
      if (!outgoing) {
        style.clipPath = `inset(0 ${((1 - p) * 100).toFixed(2)}% 0 0)`
      }
      break
    case 'blur':
      style.filter = outgoing
        ? `blur(${(p * 10).toFixed(2)}px)`
        : `blur(${((1 - p) * 10).toFixed(2)}px)`
      style.opacity = outgoing ? 1 - p : p
      break
    case 'fade':
    default:
      style.opacity = outgoing ? 1 - p : p
      break
  }

  return style
}
