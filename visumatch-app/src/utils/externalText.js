// Helpers for displaying untrusted metadata from external clip sources
// (Wikimedia Commons / Internet Archive). Vue escapes interpolated text, but
// values still need tag/control-character stripping and URL scheme checks.

const SOURCE_LABELS = {
  pixabay: 'Pixabay',
  pexels: 'Pexels',
  wikimedia: 'Wikimedia',
  internet_archive: 'Internet Archive',
  internal: 'Internal',
}

export function stripExternalText(value, maxLength = 300) {
  const text = String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > maxLength ? `${text.slice(0, maxLength).trim()}…` : text
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function safeExternalUrl(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.toString()
  } catch {
    return null
  }
}

// Media URLs may be absolute http(s) or same-origin relative paths. Anything
// with a dangerous scheme (javascript:, data:, vbscript:) is rejected.
export function safeMediaUrl(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    try {
      const url = new URL(raw)
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
    } catch {
      return null
    }
  }
  return raw
}

export function sourceLabel(provider) {
  const key = String(provider || '').toLowerCase()
  return SOURCE_LABELS[key] || (key ? key : 'Sumber')
}

export function licenseLabel(item) {
  const name = stripExternalText(item?.license_name, 60)
  if (name) return name
  if (item?.public_domain) return 'Domain publik'
  return ''
}

export function isAttributionRequired(item) {
  return Boolean(item?.attribution_required) || Boolean(item?.share_alike)
}

export function isShareAlike(item) {
  return Boolean(item?.share_alike)
}

const SOURCE_FAILURE_TEXT = {
  wikimedia: 'Wikimedia Commons sedang tidak merespons.',
  internet_archive: 'Internet Archive sedang tidak merespons.',
  pexels: 'Pexels sedang tidak merespons.',
  pixabay: 'Pixabay sedang tidak merespons.',
}

// Turn backend warning codes into messages a user can understand. Unknown
// warnings are shown as-is so new diagnostics are never hidden.
export function warningText(warning) {
  const value = String(warning || '').trim()
  if (!value) return ''
  if (value === 'COPYRIGHT_CHARACTER_UNAVAILABLE') return ''
  if (value === 'EXTERNAL_PROVIDER_NOT_CONFIGURED') {
    return 'Penyedia stok video belum dikonfigurasi. Hubungi admin untuk mengisi API key Pexels/Pixabay.'
  }
  if (value.startsWith('EXTERNAL_SEARCH_FAILED:')) {
    const detail = value.slice('EXTERNAL_SEARCH_FAILED:'.length).trim()
    return detail ? `Pencarian stok video gagal: ${detail}` : 'Pencarian stok video gagal.'
  }
  if (value.startsWith('INTERNAL_SEARCH_FAILED:')) {
    return 'Pencarian aset internal gagal.'
  }
  if (value.startsWith('SOURCE_FAILED:')) {
    const source = value.slice('SOURCE_FAILED:'.length).trim()
    return (
      SOURCE_FAILURE_TEXT[source] ||
      `Sumber ${sourceLabel(source)} sedang tidak merespons.`
    )
  }
  if (value.startsWith('SOURCE_DISABLED:')) {
    const source = value.slice('SOURCE_DISABLED:'.length).trim()
    return `Sumber ${sourceLabel(source)} dinonaktifkan di server.`
  }
  return value
}

export function visibleWarnings(warnings) {
  return (Array.isArray(warnings) ? warnings : []).map(warningText).filter(Boolean)
}
