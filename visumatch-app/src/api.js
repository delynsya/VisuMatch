import router from './router'
import { showToast } from './toast'

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000/api/v1'

export async function apiRequest(endpoint, options = {}) {
  const { silent = false, ...requestOptions } = options
  const url = `${BASE_URL}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`
  const token = localStorage.getItem('token')

  const headers = new Headers(requestOptions.headers || {})

  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`)
  }

  // Set JSON Content-Type only if not FormData and not already set
  const isFormData = requestOptions.body instanceof FormData
  if (!isFormData && !headers.has('Content-Type') && requestOptions.body && typeof requestOptions.body === 'string') {
    headers.set('Content-Type', 'application/json')
  }

  const fetchOptions = {
    ...requestOptions,
    headers,
  }

  try {
    const res = await fetch(url, fetchOptions)

    // Handle 401 Unauthorized
    if (res.status === 401) {
      localStorage.removeItem('token')
      localStorage.removeItem('user')
      if (router.currentRoute.value.path !== '/login') {
        router.push('/login')
      }
    }

    // Check if response is blob / file download
    const contentType = res.headers.get('content-type') || ''
    if (
      contentType.includes('application/xml') ||
      contentType.includes('text/plain') ||
      contentType.includes('application/octet-stream') ||
      contentType.includes('video/')
    ) {
      if (!res.ok) {
        let errorMsg = `Request gagal dengan status ${res.status}`
        try {
          const errData = await res.json()
          errorMsg = errData?.error?.message || errData?.message || errorMsg
        } catch {
          // ignore
        }
        if (!silent) showToast(errorMsg, 'error')
        throw new Error(errorMsg)
      }
      return await res.blob()
    }

    let data = null
    const text = await res.text()
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = text
      }
    }

    if (!res.ok) {
      const errorMessage =
        (typeof data === 'object' && data?.error?.message) ||
        (typeof data === 'object' && data?.message) ||
        `Terjadi kesalahan (${res.status})`

      if (!silent) showToast(errorMessage, 'error')

      const err = new Error(errorMessage)
      err.status = res.status
      err.data = data
      throw err
    }

    return data
  } catch (err) {
    if (err.name === 'TypeError' && err.message?.includes('fetch')) {
      const netMsg = 'Tidak dapat terhubung ke server backend atau terjadi kendala CORS.'
      if (!silent) {
        showToast(netMsg, 'error')
        console.error('[API Network/CORS Error]', err)
      }
    }
    throw err
  }
}

export const api = {
  // Auth
  register: (username, email, password) =>
    apiRequest('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, email, password }),
    }),
  verifyEmail: (email, code) =>
    apiRequest('/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ email, code }),
    }),
  resendCode: (email) =>
    apiRequest('/auth/resend-code', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  login: (identifier, password) => {
    // If identifier contains @, pass as email, otherwise username
    // Or pass both / match schema
    const isEmail = identifier.includes('@')
    const body = isEmail
      ? { email: identifier, password }
      : { username: identifier, password }
    return apiRequest('/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  getMe: () => apiRequest('/auth/me', { method: 'GET' }),

  // Account settings
  updateProfile: (username) =>
    apiRequest('/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify({ username }),
    }),
  uploadAvatar: (file) => {
    const formData = new FormData()
    formData.append('file', file)
    return apiRequest('/auth/avatar', {
      method: 'POST',
      body: formData,
    })
  },
  deleteAvatar: () => apiRequest('/auth/avatar', { method: 'DELETE' }),
  changePassword: (currentPassword, newPassword) =>
    apiRequest('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({
        current_password: currentPassword,
        new_password: newPassword,
      }),
    }),
  logoutAll: () => apiRequest('/auth/logout-all', { method: 'POST', body: JSON.stringify({}) }),
  verifyCurrentEmail: (currentEmail) =>
    apiRequest('/auth/change-email/verify-current', {
      method: 'POST',
      body: JSON.stringify({ current_email: currentEmail }),
    }),
  requestEmailChange: (currentEmail, newEmail) =>
    apiRequest('/auth/change-email/request', {
      method: 'POST',
      body: JSON.stringify({
        current_email: currentEmail,
        new_email: newEmail,
      }),
    }),
  verifyEmailChange: (code) =>
    apiRequest('/auth/change-email/verify', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),
  cancelEmailChange: () => apiRequest('/auth/change-email', { method: 'DELETE' }),
  getSubscription: () => apiRequest('/auth/subscription', { method: 'GET' }),
  cancelSubscription: () =>
    apiRequest('/auth/subscription/cancel', { method: 'POST', body: JSON.stringify({}) }),
  deleteAccount: (password) =>
    apiRequest('/auth/account', {
      method: 'DELETE',
      body: JSON.stringify({ password }),
    }),

  // Billing / Midtrans
  getBillingPlans: () => apiRequest('/billing/plans', { method: 'GET' }),
  getBillingConfig: () => apiRequest('/billing/config', { method: 'GET' }),
  checkoutBilling: (months, autoRenew) =>
    apiRequest('/billing/checkout', {
      method: 'POST',
      body: JSON.stringify({ months, auto_renew: autoRenew }),
    }),
  startPremiumTrial: () => apiRequest('/billing/trial', { method: 'POST', body: JSON.stringify({}) }),
  getTrialEligibility: () => apiRequest('/billing/trial/eligibility', { method: 'GET' }),
  getBillingTransactions: () => apiRequest('/billing/transactions', { method: 'GET' }),
  getBillingTransaction: (orderId) =>
    apiRequest(`/billing/transactions/${encodeURIComponent(orderId)}`, { method: 'GET' }),
  syncBillingTransaction: (orderId) =>
    apiRequest(`/billing/transactions/${encodeURIComponent(orderId)}/sync`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  cancelBillingTransaction: (orderId) =>
    apiRequest(`/billing/transactions/${encodeURIComponent(orderId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  // Projects
  getProjects: () => apiRequest('/projects', { method: 'GET' }),
  getProjectDetail: (id) => apiRequest(`/projects/${id}`, { method: 'GET' }),
  createProject: (projectName, resolution = '1080p') =>
    apiRequest('/projects', {
      method: 'POST',
      body: JSON.stringify({ project_name: projectName, resolution }),
    }),
  updateProjectName: (id, projectName) =>
    apiRequest(`/projects/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ project_name: projectName }),
    }),
  deleteProject: (id) =>
    apiRequest(`/projects/${id}`, {
      method: 'DELETE',
    }),
  updateAISettings: (id, settings) =>
    apiRequest(`/projects/${id}/ai-settings`, {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),

  // Editor state (audio edits, fades)
  getEditorState: (id) =>
    apiRequest(`/projects/${id}/editor-state`, { method: 'GET' }),
  saveEditorState: (id, state) =>
    apiRequest(`/projects/${id}/editor-state`, {
      method: 'PUT',
      body: JSON.stringify(state),
    }),

  // Upload A-Roll
  uploadARoll: (projectId, file) => {
    const formData = new FormData()
    formData.append('file', file)
    return apiRequest(`/projects/${projectId}/aroll`, {
      method: 'POST',
      body: formData,
    })
  },

  // Uploaded B-Roll clips ("Klip saya")
  getUserClips: (projectId) =>
    apiRequest(`/projects/${projectId}/user-clips`, { method: 'GET' }),
  uploadUserClip: (projectId, file) => {
    const formData = new FormData()
    formData.append('file', file)
    return apiRequest(`/projects/${projectId}/user-clips`, {
      method: 'POST',
      body: formData,
    })
  },
  renameUserClip: (clipId, displayName) =>
    apiRequest(`/user-clips/${clipId}`, {
      method: 'PATCH',
      body: JSON.stringify({ display_name: displayName }),
    }),
  deleteUserClip: (clipId, force = false) =>
    apiRequest(`/user-clips/${clipId}${force ? '?force=true' : ''}`, {
      method: 'DELETE',
      silent: true,
    }),

  // Multimodal Audio-Context B-Roll Matcher
  generateAutoBroll: (projectId, formData, options = {}) =>
    apiRequest(`/projects/${projectId}/auto-broll`, {
      method: 'POST',
      body: formData,
      ...options,
    }),
  getAutoBrollJob: (projectId, jobId) =>
    apiRequest(`/projects/${projectId}/auto-broll/${jobId}`, { method: 'GET', silent: true }),
  getAudioAnalysisStatus: (projectId, mediaId) => {
    const query = mediaId != null ? `?mediaId=${encodeURIComponent(mediaId)}` : ''
    return apiRequest(`/projects/${projectId}/audio-analysis/status${query}`, {
      method: 'GET',
      silent: true,
    })
  },
  cancelAutoBrollJob: (projectId, jobId) =>
    apiRequest(`/projects/${projectId}/auto-broll/${jobId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
      silent: true,
    }),
  undoAutoBroll: (projectId, token) =>
    apiRequest(`/projects/${projectId}/auto-broll/undo`, {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),
  moveAutoBrollToV1: (projectId) =>
    apiRequest(`/projects/${projectId}/auto-broll/move-to-v1`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  undoMoveAutoBrollToV1: (projectId, token) =>
    apiRequest(`/projects/${projectId}/auto-broll/move-to-v1/undo`, {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  // Auto subtitle (Whisper + optional Gemini cleanup)
  startAutoSubtitle: (projectId, payload) =>
    apiRequest(`/projects/${projectId}/auto-subtitle`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),
  getAutoSubtitleJob: (projectId, jobId) =>
    apiRequest(`/projects/${projectId}/auto-subtitle/${jobId}`, { method: 'GET', silent: true }),
  cancelAutoSubtitleJob: (projectId, jobId) =>
    apiRequest(`/projects/${projectId}/auto-subtitle/${jobId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
      silent: true,
    }),

  // Pipeline Status & Manual stages
  getPipelineStatus: (projectId) =>
    apiRequest(`/projects/${projectId}/pipeline-status`, { method: 'GET' }),

  // Timeline
  getTimeline: (projectId) =>
    apiRequest(`/projects/${projectId}/timeline`, { method: 'GET' }),
  patchTimeline: (projectId, edlId, updateData) =>
    apiRequest(`/projects/${projectId}/timeline/${edlId}`, {
      method: 'PATCH',
      body: JSON.stringify(updateData),
    }),
  deleteTimeline: (edlId) =>
    apiRequest(`/timeline/${edlId}`, {
      method: 'DELETE',
    }),
  regenerateTimeline: (edlId, payload) => {
    const body =
      payload && typeof payload === 'object'
        ? payload
        : { keyword: payload || undefined }
    return apiRequest(`/timeline/${edlId}/regenerate`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  // Search B-Roll & Add from search
  searchBroll: (params) => {
    const query = new URLSearchParams()
    if (params.q) query.set('q', params.q)
    if (params.source) query.set('source', params.source)
    if (params.page) query.set('page', params.page)
    if (params.per_page) query.set('per_page', params.per_page)
    if (params.orientation) query.set('orientation', params.orientation)
    return apiRequest(`/search/broll?${query.toString()}`, {
      method: 'GET',
      signal: params.signal,
      silent: params.silent,
    })
  },
  getBrollSuggestions: (q) =>
    apiRequest(`/search/broll/suggestions?q=${encodeURIComponent(q)}`, {
      method: 'GET',
      silent: true,
    }),
  getBrollStreamToken: (brollId) =>
    apiRequest(`/b-roll/${brollId}/stream-token`, { method: 'GET', silent: true }),
  addTimelineFromSearch: (projectId, payload) =>
    apiRequest(`/projects/${projectId}/timeline/from-search`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Export
  exportTimeline: async (projectId, format = 'xml') => {
    return apiRequest(`/projects/${projectId}/export/timeline?format=${format}`, {
      method: 'GET',
    })
  },
  getExportOptions: (projectId) =>
    apiRequest(`/projects/${projectId}/export/options`, { method: 'GET' }),
  startExport: (projectId, payload) =>
    apiRequest(`/projects/${projectId}/export/video`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getExportJob: (jobId) => apiRequest(`/exports/${jobId}`, { method: 'GET' }),
  cancelExport: (jobId) =>
    apiRequest(`/exports/${jobId}/cancel`, { method: 'POST', body: JSON.stringify({}) }),
  getProjectExports: (projectId) =>
    apiRequest(`/projects/${projectId}/exports`, { method: 'GET' }),
  downloadExport: (jobId) =>
    apiRequest(`/exports/${jobId}/download`, { method: 'GET' }),
  getExportCredits: (projectId) =>
    apiRequest(`/projects/${projectId}/export/credits`, { method: 'GET', silent: true }),
  downloadExportCredits: (projectId) =>
    apiRequest(`/projects/${projectId}/export/credits/download`, { method: 'GET' }),

  // Admin Assets
  getAssets: () => apiRequest('/assets', { method: 'GET' }),
  getAdminAssets: () => apiRequest('/admin/assets', { method: 'GET' }),
  createAdminAsset: (formData) =>
    apiRequest('/admin/assets', {
      method: 'POST',
      body: formData,
    }),
  updateAdminAsset: (id, data) =>
    apiRequest(`/admin/assets/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteAdminAsset: (id) =>
    apiRequest(`/admin/assets/${id}`, {
      method: 'DELETE',
    }),

  // Admin API Keys
  getAdminApiKeys: () => apiRequest('/admin/api-keys', { method: 'GET' }),
  createAdminApiKey: (payload) =>
    apiRequest('/admin/api-keys', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
}
