export const TEXT_FONTS = [
  { value: "'Public Sans', sans-serif", label: 'Public Sans' },
  { value: "'Barlow Semi Condensed', sans-serif", label: 'Barlow Semi Condensed' },
]

export const TEXT_ALIGNMENTS = [
  { value: 'left', label: 'Kiri' },
  { value: 'center', label: 'Tengah' },
  { value: 'right', label: 'Kanan' },
]

export const TEXT_PRESETS = [
  {
    key: 'classic-bottom',
    label: 'Klasik bawah',
    style: {
      x: 50,
      y: 84,
      font: "'Public Sans', sans-serif",
      fontSize: 5,
      color: '#FFFFFF',
      bold: false,
      background: false,
      backgroundColor: '#000000',
      backgroundOpacity: 0.65,
      align: 'center',
      fadeIn: 0.3,
      fadeOut: 0.3,
    },
  },
  {
    key: 'boxed',
    label: 'Kotak berlatar',
    style: {
      x: 50,
      y: 80,
      font: "'Public Sans', sans-serif",
      fontSize: 4.2,
      color: '#FFFFFF',
      bold: false,
      background: true,
      backgroundColor: '#000000',
      backgroundOpacity: 0.65,
      align: 'center',
      fadeIn: 0.25,
      fadeOut: 0.25,
    },
  },
  {
    key: 'big-center',
    label: 'Huruf besar tengah',
    style: {
      x: 50,
      y: 50,
      font: "'Barlow Semi Condensed', sans-serif",
      fontSize: 9,
      color: '#FFFFFF',
      bold: true,
      background: false,
      backgroundColor: '#000000',
      backgroundOpacity: 0.65,
      align: 'center',
      fadeIn: 0.35,
      fadeOut: 0.35,
    },
  },
]

export const DEFAULT_TEXT_PRESET = 'classic-bottom'

export function resolveTextPreset(key) {
  return (
    TEXT_PRESETS.find((preset) => preset.key === key) || TEXT_PRESETS[0]
  )
}

export function textPresetStyle(key) {
  return { ...resolveTextPreset(key).style, preset: resolveTextPreset(key).key }
}

export function hexToRgba(hex, alpha = 1) {
  const raw = String(hex || '#000000').replace('#', '')
  const value =
    raw.length === 3
      ? raw
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : raw
  if (value.length !== 6) {
    return `rgba(0, 0, 0, ${alpha})`
  }
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

export function textOpacityAt(clip, time) {
  const start = Number(clip?.start) || 0
  const end = Number(clip?.end) || start
  const length = Math.max(0.001, end - start)
  const local = Math.min(Math.max((Number(time) || 0) - start, 0), length)
  let opacity = 1
  const fadeIn = Math.max(0, Number(clip?.fadeIn) || 0)
  const fadeOut = Math.max(0, Number(clip?.fadeOut) || 0)
  if (fadeIn > 0 && local < fadeIn) {
    opacity = Math.min(opacity, local / fadeIn)
  }
  if (fadeOut > 0 && length - local < fadeOut) {
    opacity = Math.min(opacity, (length - local) / fadeOut)
  }
  return Math.min(Math.max(opacity, 0), 1)
}
