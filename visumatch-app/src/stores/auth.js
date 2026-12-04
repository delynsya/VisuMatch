import { ref, computed } from 'vue'
import { api } from '../api'
import { API_BASE_URL } from '../utils/media'

const token = ref(localStorage.getItem('token') || '')
const user = ref(JSON.parse(localStorage.getItem('user') || 'null'))

const planIsActive = (userValue) => {
  if (userValue?.plan !== 'premium') return false
  const expiresAt = userValue?.plan_expires_at
  if (!expiresAt) return true
  const time = new Date(expiresAt).getTime()
  return Number.isFinite(time) ? time > Date.now() : true
}

export function useAuth() {
  const isAuthenticated = computed(() => !!token.value)
  const role = computed(() => user.value?.role || localStorage.getItem('role') || '')
  const isAdmin = computed(() => role.value === 'Admin')
  const username = computed(() => user.value?.username || '')
  const plan = computed(() => (planIsActive(user.value) ? 'premium' : 'free'))
  const isPremium = computed(() => plan.value === 'premium')
  const planExpiresAt = computed(() => user.value?.plan_expires_at || null)
  const hasPendingEmail = computed(() => Boolean(user.value?.has_pending_email))
  const maskedEmail = computed(() => user.value?.masked_email || '')
  const maskedPendingEmail = computed(
    () => user.value?.masked_pending_email || '',
  )

  const avatarUrl = computed(() => {
    const version = user.value?.avatar_updated_at
    if (!version) return ''
    const authToken = token.value || localStorage.getItem('token') || ''
    const base = String(API_BASE_URL || '').replace(/\/$/, '')
    return `${base}/auth/me/avatar?token=${encodeURIComponent(authToken)}&v=${encodeURIComponent(version)}`
  })

  const setAuth = (tokenVal, userVal) => {
    token.value = tokenVal || ''
    user.value = userVal || null
    if (tokenVal) {
      localStorage.setItem('token', tokenVal)
    } else {
      localStorage.removeItem('token')
    }
    if (userVal) {
      localStorage.setItem('user', JSON.stringify(userVal))
      if (userVal.role) {
        localStorage.setItem('role', userVal.role)
      }
    } else {
      localStorage.removeItem('user')
      localStorage.removeItem('role')
    }
  }

  const updateUser = (userVal) => {
    if (!userVal) return
    setAuth(token.value || localStorage.getItem('token') || '', userVal)
  }

  const applyAuthResponse = (data) => {
    if (!data?.user) return
    setAuth(data.token || token.value || localStorage.getItem('token') || '', data.user)
  }

  const refreshProfile = async () => {
    try {
      const res = await api.getMe()
      if (res?.user) {
        updateUser(res.user)
        return res.user
      }
    } catch (err) {
      if (err?.status === 401) {
        logout()
      }
    }
    return null
  }

  const login = async (identifier, passwordInput) => {
    const data = await api.login(identifier, passwordInput)
    if (data.token) {
      const userData = data.user || { username: identifier, role: 'Creator' }
      setAuth(data.token, userData)
      
      // Attempt to refresh profile with /auth/me for fresh info
      try {
        const meRes = await api.getMe()
        if (meRes.user) {
          setAuth(data.token, meRes.user)
        }
      } catch (e) {
        // me call failsafe
      }
    }
    return data
  }

  const logout = () => {
    setAuth('', null)
    localStorage.removeItem('token')
    localStorage.removeItem('user')
    localStorage.removeItem('role')
  }

  const restoreSession = async () => {
    const storedToken = localStorage.getItem('token')
    if (!storedToken) {
      logout()
      return false
    }
    token.value = storedToken
    const storedUser = JSON.parse(localStorage.getItem('user') || 'null')
    if (storedUser) {
      user.value = storedUser
    }
    try {
      const meRes = await api.getMe()
      if (meRes.user) {
        setAuth(storedToken, meRes.user)
        return true
      }
    } catch (err) {
      if (err?.status === 401) {
        logout()
        return false
      }
    }
    return !!token.value
  }

  return {
    token,
    user,
    role,
    isAdmin,
    username,
    plan,
    isPremium,
    planExpiresAt,
    hasPendingEmail,
    maskedEmail,
    maskedPendingEmail,
    avatarUrl,
    isAuthenticated,
    setAuth,
    updateUser,
    applyAuthResponse,
    refreshProfile,
    login,
    logout,
    restoreSession,
  }
}

