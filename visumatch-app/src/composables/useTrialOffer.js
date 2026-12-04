import { ref } from 'vue'
import { api } from '../api'
import { showToast } from '../toast'
import { useAuth } from '../stores/auth'

const SESSION_KEY = 'visumatch.trialOffer.dismissed'

const isOpen = ref(false)
const isLoading = ref(false)
const isStarting = ref(false)
const eligibility = ref(null)
const errorMessage = ref('')
let onStartedCallback = null

export function useTrialOffer() {
  const auth = useAuth()

  const canOffer = () =>
    Boolean(eligibility.value?.eligible || eligibility.value?.offer_upgrade)

  const loadEligibility = async () => {
    try {
      eligibility.value = await api.getTrialEligibility()
    } catch {
      eligibility.value = null
    }
    return eligibility.value
  }

  const open = async (options = {}) => {
    onStartedCallback = options.onStarted || null
    errorMessage.value = ''
    isLoading.value = true
    await loadEligibility()
    isLoading.value = false
    if (canOffer()) isOpen.value = true
  }

  const close = () => {
    isOpen.value = false
    errorMessage.value = ''
  }

  const dismiss = () => {
    try {
      sessionStorage.setItem(SESSION_KEY, '1')
    } catch {
      // storage unavailable
    }
    close()
  }

  const start = async () => {
    if (isStarting.value) return
    isStarting.value = true
    errorMessage.value = ''
    try {
      const res = await api.startPremiumTrial()
      if (res?.user) auth.updateUser(res.user)
      showToast(res?.message || 'Masa coba Premium dimulai', 'success')
      close()
      const cb = onStartedCallback
      onStartedCallback = null
      if (cb) cb(res)
    } catch (err) {
      errorMessage.value = err?.message || 'Gagal memulai masa coba Premium.'
    } finally {
      isStarting.value = false
    }
  }

  // Called after a fresh login: always re-evaluate and ignore the session flag.
  const offerAfterLogin = async () => {
    try {
      sessionStorage.removeItem(SESSION_KEY)
    } catch {
      // ignore
    }
    await open()
  }

  // Called on app mount: only shows once per browser session.
  const maybeOffer = async () => {
    if (!auth.isAuthenticated.value || auth.isAdmin.value) return
    try {
      if (sessionStorage.getItem(SESSION_KEY)) return
    } catch {
      // ignore
    }
    await open()
  }

  return {
    isOpen,
    isLoading,
    isStarting,
    eligibility,
    errorMessage,
    open,
    close,
    dismiss,
    start,
    loadEligibility,
    offerAfterLogin,
    maybeOffer,
  }
}
