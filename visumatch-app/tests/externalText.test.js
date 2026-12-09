import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  escapeHtml,
  isAttributionRequired,
  isShareAlike,
  licenseLabel,
  safeExternalUrl,
  safeMediaUrl,
  sourceLabel,
  stripExternalText,
} from '../src/utils/externalText.js'

describe('stripExternalText', () => {
  it('removes tags and control characters', () => {
    assert.equal(stripExternalText('Hello <b>world</b>'), 'Hello world')
    assert.equal(stripExternalText('line\u0000break\n\ttab'), 'line break tab')
  })

  it('prevents script content from rendering as markup', () => {
    assert.equal(stripExternalText('<script>alert(1)</script>clip'), 'alert(1) clip')
    assert.ok(!stripExternalText('<img src=x onerror=alert(1)>').includes('<'))
  })

  it('truncates long values with an ellipsis', () => {
    const result = stripExternalText('a'.repeat(50), 10)
    assert.ok(result.length <= 11)
    assert.ok(result.endsWith('…'))
  })
})

describe('escapeHtml', () => {
  it('escapes HTML metacharacters', () => {
    assert.equal(escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;')
  })

  it('neutralises a script tag', () => {
    const escaped = escapeHtml('<script>alert(1)</script>')
    assert.ok(!escaped.includes('<script>'))
    assert.ok(escaped.includes('&lt;script&gt;'))
  })
})

describe('safeExternalUrl', () => {
  it('allows http and https links', () => {
    assert.equal(
      safeExternalUrl('https://commons.wikimedia.org/wiki/File:X'),
      'https://commons.wikimedia.org/wiki/File:X',
    )
    assert.equal(safeExternalUrl('http://archive.org/details/x'), 'http://archive.org/details/x')
  })

  it('rejects javascript and data URLs', () => {
    assert.equal(safeExternalUrl('javascript:alert(1)'), null)
    assert.equal(safeExternalUrl('data:text/html,<script>'), null)
    assert.equal(safeExternalUrl(''), null)
  })
})

describe('safeMediaUrl', () => {
  it('keeps http(s) and relative media paths', () => {
    assert.equal(safeMediaUrl('https://upload.wikimedia.org/x.jpg'), 'https://upload.wikimedia.org/x.jpg')
    assert.equal(safeMediaUrl('/api/v1/b-roll/1/stream?token=x'), '/api/v1/b-roll/1/stream?token=x')
  })

  it('rejects dangerous schemes', () => {
    assert.equal(safeMediaUrl('javascript:alert(1)'), null)
    assert.equal(safeMediaUrl('data:image/svg+xml,<svg onload=alert(1)>'), null)
    assert.equal(safeMediaUrl(''), null)
  })
})

describe('labels', () => {
  it('maps provider ids to readable labels', () => {
    assert.equal(sourceLabel('wikimedia'), 'Wikimedia')
    assert.equal(sourceLabel('internet_archive'), 'Internet Archive')
    assert.equal(sourceLabel('pixabay'), 'Pixabay')
  })

  it('falls back to a public-domain label when no license name exists', () => {
    assert.equal(licenseLabel({ license_name: 'CC BY 4.0' }), 'CC BY 4.0')
    assert.equal(licenseLabel({ public_domain: true }), 'Domain publik')
    assert.equal(licenseLabel({}), '')
  })

  it('detects attribution and share-alike flags', () => {
    assert.equal(isAttributionRequired({ attribution_required: true }), true)
    assert.equal(isAttributionRequired({ share_alike: true }), true)
    assert.equal(isAttributionRequired({}), false)
    assert.equal(isShareAlike({ share_alike: true }), true)
    assert.equal(isShareAlike({ license_name: 'CC BY 4.0' }), false)
  })
})
