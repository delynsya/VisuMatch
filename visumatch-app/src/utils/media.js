export const API_BASE_URL =
  import.meta.env.VITE_API_URL || 'http://localhost:3000/api/v1'

export function storageOrigin() {
  return API_BASE_URL.replace(/\/api\/v1\/?$/, '')
}

export function resolveClipPreviewUrl(clip) {
  if (!clip) return null
  if (clip.b_roll?.source_url) return clip.b_roll.source_url
  if (clip.asset?.file_path) {
    return `${storageOrigin()}/storage/${clip.asset.file_path}`
  }
  return null
}

export function isAudioFileName(name) {
  const ext = String(name || '').toLowerCase()
  return (
    ext.endsWith('.mp3') ||
    ext.endsWith('.wav') ||
    ext.endsWith('.mpeg') ||
    ext.endsWith('.ogg') ||
    ext.endsWith('.m4a') ||
    ext.endsWith('.aac')
  )
}

export function formatBytes(bytes) {
  if (!bytes) return '0 KB'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function formatResolution(res) {
  if (res === '1080p') return '16:9'
  if (res === '720p') return '9:16'
  if (res === '1:1') return '1:1'
  return res || '16:9'
}
