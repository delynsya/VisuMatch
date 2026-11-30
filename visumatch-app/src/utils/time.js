export function clamp(value, min, max) {
  return Math.min(Math.max(Number(value) || 0, min), max)
}

export function formatTimecode(seconds) {
  const s = Math.max(0, Number(seconds) || 0)
  const hrs = Math.floor(s / 3600)
  const mins = Math.floor((s % 3600) / 60)
  const secs = Math.floor(s % 60)
  const frames = Math.floor((s - Math.floor(s)) * 30)
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)}:${pad(frames)}`
}

export function formatClock(seconds) {
  const s = Math.max(0, Number(seconds) || 0)
  const mins = Math.floor(s / 60)
  const secs = Math.floor(s % 60)
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}
