<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  AlertTriangle,
  Camera,
  Check,
  CreditCard,
  Eye,
  EyeOff,
  Loader2,
  LogOut,
  Mail,
  Monitor,
  ReceiptText,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserRound,
  X,
} from 'lucide-vue-next'
import { api } from '../api'
import { showToast } from '../toast'
import { useAuth } from '../stores/auth'

const route = useRoute()
const router = useRouter()

const {
  user,
  username,
  isPremium,
  planExpiresAt,
  hasPendingEmail,
  avatarUrl,
  isAdmin,
  token,
  applyAuthResponse,
  updateUser,
  refreshProfile,
  logout,
} = useAuth()

const MAX_AVATAR_BYTES = 2 * 1024 * 1024
const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp']

const sections = computed(() => {
  const base = [
    { key: 'profil', label: 'Profil', icon: UserRound },
    { key: 'keamanan', label: 'Keamanan', icon: ShieldCheck },
    { key: 'email', label: 'Email', icon: Mail },
  ]
  if (!isAdmin.value) {
    base.push({ key: 'langganan', label: 'Langganan', icon: CreditCard })
    base.push({ key: 'pembayaran', label: 'Pembayaran', icon: ReceiptText })
    base.push({ key: 'hapus', label: 'Hapus Akun', icon: Trash2 })
  }
  return base
})

const activeSection = ref('profil')

watch(
  () => route.hash,
  (hash) => {
    if (hash === '#langganan' && !isAdmin.value) {
      activeSection.value = 'langganan'
    }
    if (hash === '#pembayaran' && !isAdmin.value) {
      activeSection.value = 'pembayaran'
    }
  },
)

// ==========================================
// Profil
// ==========================================
const profileName = ref(username.value)
const isSavingProfile = ref(false)
const profileError = ref('')
const avatarInput = ref(null)
const avatarPreview = ref('')
const isUploadingAvatar = ref(false)
const avatarError = ref('')

watch(username, (value) => {
  if (!isSavingProfile.value) profileName.value = value
})

const saveProfile = async () => {
  profileError.value = ''
  const value = profileName.value.trim()

  if (value.length < 3) {
    profileError.value = 'Nama pengguna minimal 3 karakter.'
    return
  }
  if (!/^[a-zA-Z0-9_]+$/.test(value)) {
    profileError.value = 'Nama pengguna hanya boleh berisi huruf, angka, atau garis bawah.'
    return
  }

  isSavingProfile.value = true
  try {
    const res = await api.updateProfile(value)
    applyAuthResponse(res)
    showToast('Profil berhasil diperbarui', 'success')
  } catch (err) {
    profileError.value = err?.message || 'Gagal memperbarui profil.'
  } finally {
    isSavingProfile.value = false
  }
}

const pickAvatar = () => avatarInput.value?.click()

const uploadAvatarFile = async (file) => {
  if (!AVATAR_TYPES.includes(file.type)) {
    avatarError.value = 'Format foto harus PNG, JPEG, atau WEBP.'
    return
  }
  if (file.size > MAX_AVATAR_BYTES) {
    avatarError.value = 'Ukuran foto maksimal 2 MB.'
    return
  }

  avatarError.value = ''
  isUploadingAvatar.value = true
  try {
    const res = await api.uploadAvatar(file)
    updateUser(res.user)
    showToast('Foto profil berhasil diperbarui', 'success')
  } catch (err) {
    avatarError.value = err?.message || 'Gagal mengunggah foto profil.'
  } finally {
    isUploadingAvatar.value = false
    if (avatarPreview.value) {
      URL.revokeObjectURL(avatarPreview.value)
      avatarPreview.value = ''
    }
    if (avatarInput.value) avatarInput.value.value = ''
  }
}

const onAvatarSelected = (event) => {
  const file = event.target.files?.[0]
  if (!file) return
  if (avatarPreview.value) URL.revokeObjectURL(avatarPreview.value)
  avatarPreview.value = URL.createObjectURL(file)
  uploadAvatarFile(file)
}

const removeAvatar = async () => {
  avatarError.value = ''
  isUploadingAvatar.value = true
  try {
    const res = await api.deleteAvatar()
    updateUser(res.user)
    showToast('Foto profil dihapus', 'success')
  } catch (err) {
    avatarError.value = err?.message || 'Gagal menghapus foto profil.'
  } finally {
    isUploadingAvatar.value = false
  }
}

// ==========================================
// Keamanan
// ==========================================
const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const showCurrentPassword = ref(false)
const showNewPassword = ref(false)
const isChangingPassword = ref(false)
const passwordError = ref('')

const passwordStrength = computed(() => {
  const value = newPassword.value
  let score = 0
  if (value.length >= 8) score += 1
  if (value.length >= 12) score += 1
  if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score += 1
  if (/\d/.test(value)) score += 1
  if (/[^A-Za-z0-9]/.test(value)) score += 1
  return Math.min(score, 4)
})

const strengthLabel = computed(() => {
  return ['Sangat lemah', 'Lemah', 'Cukup', 'Kuat', 'Sangat kuat'][passwordStrength.value]
})

const strengthClass = computed(() => {
  if (passwordStrength.value <= 1) return 'bg-signal'
  if (passwordStrength.value === 2) return 'bg-ochre'
  return 'bg-moss'
})

const changePassword = async () => {
  passwordError.value = ''
  const value = newPassword.value

  if (!currentPassword.value) {
    passwordError.value = 'Masukkan kata sandi saat ini.'
    return
  }
  if (value.length < 8) {
    passwordError.value = 'Kata sandi baru minimal 8 karakter.'
    return
  }
  if (!/^(?=.*[a-zA-Z])(?=.*\d)/.test(value)) {
    passwordError.value = 'Kata sandi baru harus memuat kombinasi huruf dan angka.'
    return
  }
  if (value !== confirmPassword.value) {
    passwordError.value = 'Konfirmasi kata sandi tidak cocok.'
    return
  }
  if (value === currentPassword.value) {
    passwordError.value = 'Kata sandi baru harus berbeda dari kata sandi lama.'
    return
  }

  isChangingPassword.value = true
  try {
    const res = await api.changePassword(currentPassword.value, value)
    applyAuthResponse(res)
    currentPassword.value = ''
    newPassword.value = ''
    confirmPassword.value = ''
    showToast('Kata sandi berhasil diubah', 'success')
  } catch (err) {
    passwordError.value = err?.message || 'Gagal mengubah kata sandi.'
  } finally {
    isChangingPassword.value = false
  }
}

const decodeToken = () => {
  const raw = token.value || localStorage.getItem('token') || ''
  const parts = raw.split('.')
  if (parts.length !== 3) return null
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(atob(base64))
  } catch {
    return null
  }
}

const tokenPayload = computed(() => decodeToken())

const sessionLoginAt = computed(() => {
  const iat = tokenPayload.value?.iat
  return iat ? new Date(iat * 1000) : null
})

const sessionExpiresAt = computed(() => {
  const exp = tokenPayload.value?.exp
  return exp ? new Date(exp * 1000) : null
})

const browserLabel = computed(() => {
  const ua = navigator.userAgent || ''
  if (/Edg\//.test(ua)) return 'Microsoft Edge'
  if (/OPR\/|Opera/.test(ua)) return 'Opera'
  if (/Chrome\//.test(ua)) return 'Google Chrome'
  if (/Firefox\//.test(ua)) return 'Mozilla Firefox'
  if (/Safari\//.test(ua)) return 'Safari'
  return 'Browser tidak dikenal'
})

const isLoggingOutAll = ref(false)

const handleLogoutAll = async () => {
  if (!window.confirm('Keluar dari semua perangkat? Anda perlu masuk kembali di perangkat ini.')) {
    return
  }
  isLoggingOutAll.value = true
  try {
    await api.logoutAll()
    logout()
    router.push('/login')
    showToast('Semua perangkat telah dikeluarkan', 'success')
  } catch (err) {
    showToast(err?.message || 'Gagal keluar dari semua perangkat', 'error')
  } finally {
    isLoggingOutAll.value = false
  }
}

// ==========================================
// Email
// ==========================================
const newEmail = ref('')
const emailCode = ref('')
const emailStep = ref('request')
const isRequestingEmail = ref(false)
const isVerifyingEmail = ref(false)
const isCancelingEmail = ref(false)
const emailError = ref('')
const emailMessage = ref('')
const resendCountdown = ref(0)
let emailTimer = null

const startEmailCountdown = (duration = 60) => {
  if (emailTimer) clearInterval(emailTimer)
  resendCountdown.value = duration
  emailTimer = setInterval(() => {
    if (resendCountdown.value > 0) {
      resendCountdown.value -= 1
    } else {
      clearInterval(emailTimer)
      emailTimer = null
    }
  }, 1000)
}

const requestEmailChange = async () => {
  emailError.value = ''
  emailMessage.value = ''
  const value = newEmail.value.trim()

  if (!value || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    emailError.value = 'Masukkan alamat email yang valid.'
    return
  }
  if (value.toLowerCase() === String(user.value?.email || '').toLowerCase()) {
    emailError.value = 'Email baru sama dengan email saat ini.'
    return
  }

  isRequestingEmail.value = true
  try {
    await api.requestEmailChange(value)
    emailStep.value = 'verify'
    emailCode.value = ''
    emailMessage.value = `Kode verifikasi dikirim ke ${value}.`
    startEmailCountdown(60)
    showToast('Kode verifikasi dikirim ke email baru', 'success')
  } catch (err) {
    emailError.value = err?.message || 'Gagal mengirim kode verifikasi.'
  } finally {
    isRequestingEmail.value = false
  }
}

const verifyEmailChange = async () => {
  emailError.value = ''
  emailMessage.value = ''
  const code = emailCode.value.trim()

  if (!/^\d{6}$/.test(code)) {
    emailError.value = 'Masukkan 6 digit kode verifikasi.'
    return
  }

  isVerifyingEmail.value = true
  try {
    const res = await api.verifyEmailChange(code)
    applyAuthResponse(res)
    emailStep.value = 'request'
    newEmail.value = ''
    emailCode.value = ''
    emailMessage.value = ''
    showToast('Email berhasil diperbarui', 'success')
  } catch (err) {
    emailError.value = err?.message || 'Gagal memverifikasi email baru.'
  } finally {
    isVerifyingEmail.value = false
  }
}

const cancelEmailChange = async () => {
  isCancelingEmail.value = true
  emailError.value = ''
  try {
    await api.cancelEmailChange()
    emailStep.value = 'request'
    newEmail.value = ''
    emailCode.value = ''
    emailMessage.value = ''
    resendCountdown.value = 0
    if (emailTimer) clearInterval(emailTimer)
    showToast('Permintaan ganti email dibatalkan', 'success')
  } catch (err) {
    emailError.value = err?.message || 'Gagal membatalkan permintaan.'
  } finally {
    isCancelingEmail.value = false
  }
}

// ==========================================
// Langganan
// ==========================================
const subscription = ref(null)
const isLoadingSubscription = ref(false)
const isCancelingSubscription = ref(false)
const isStartingTrial = ref(false)
const subscriptionError = ref('')

const transactions = ref([])
const isLoadingTransactions = ref(false)
const transactionsError = ref('')

const loadSubscription = async () => {
  if (isAdmin.value) return
  isLoadingSubscription.value = true
  subscriptionError.value = ''
  try {
    subscription.value = await api.getSubscription()
  } catch (err) {
    subscriptionError.value = err?.message || 'Gagal memuat data langganan.'
  } finally {
    isLoadingSubscription.value = false
  }
}

const loadTransactions = async () => {
  if (isAdmin.value) return
  isLoadingTransactions.value = true
  transactionsError.value = ''
  try {
    const res = await api.getBillingTransactions()
    transactions.value = res.transactions || []
  } catch (err) {
    transactionsError.value = err?.message || 'Gagal memuat riwayat pembayaran.'
  } finally {
    isLoadingTransactions.value = false
  }
}

const goToPricing = () => {
  router.push('/pricing')
}

const cancelAutoRenew = async () => {
  if (
    !window.confirm(
      'Batalkan perpanjangan otomatis? Premium tetap aktif sampai tanggal berakhir, lalu akun kembali ke Free.',
    )
  ) {
    return
  }
  isCancelingSubscription.value = true
  subscriptionError.value = ''
  try {
    const res = await api.cancelSubscription()
    applyAuthResponse(res)
    await loadSubscription()
    showToast('Perpanjangan otomatis dibatalkan', 'success')
  } catch (err) {
    subscriptionError.value = err?.message || 'Gagal membatalkan perpanjangan otomatis.'
  } finally {
    isCancelingSubscription.value = false
  }
}

const startTrial = async () => {
  if (!window.confirm('Mulai masa coba Premium 7 hari? Masa coba hanya bisa diklaim sekali.')) {
    return
  }
  isStartingTrial.value = true
  subscriptionError.value = ''
  try {
    const res = await api.startPremiumTrial()
    applyAuthResponse(res)
    await loadSubscription()
    await loadTransactions()
    showToast(res.message || 'Masa coba Premium dimulai', 'success')
  } catch (err) {
    subscriptionError.value = err?.message || 'Gagal memulai masa coba Premium.'
  } finally {
    isStartingTrial.value = false
  }
}

const formatRupiah = (value) => {
  const amount = Number(value) || 0
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0,
  }).format(amount)
}

const paymentStatusLabel = (status) => {
  if (status === 'paid') return 'Lunas'
  if (status === 'pending') return 'Menunggu'
  if (status === 'failed') return 'Gagal'
  if (status === 'expired') return 'Kedaluwarsa'
  if (status === 'cancelled') return 'Dibatalkan'
  return status || '-'
}

const paymentStatusClass = (status) => {
  if (status === 'paid') return 'border-moss/50 bg-moss/10 text-moss'
  if (status === 'pending') return 'border-ochre/50 bg-ochre/10 text-ochre'
  if (status === 'failed') return 'border-signal/50 bg-signal/10 text-signal'
  return 'border-edge bg-well text-mist'
}

// ==========================================
// Hapus akun
// ==========================================
const deletePassword = ref('')
const deleteConfirm = ref('')
const isDeletingAccount = ref(false)
const deleteError = ref('')

const canDeleteAccount = computed(
  () => deletePassword.value.length > 0 && deleteConfirm.value.trim().toUpperCase() === 'HAPUS',
)

const deleteAccount = async () => {
  if (!canDeleteAccount.value) return
  deleteError.value = ''
  isDeletingAccount.value = true
  try {
    await api.deleteAccount(deletePassword.value)
    logout()
    showToast('Akun berhasil dihapus', 'success')
    router.push('/')
  } catch (err) {
    deleteError.value = err?.message || 'Gagal menghapus akun.'
  } finally {
    isDeletingAccount.value = false
  }
}

// ==========================================
// Utilitas tampilan
// ==========================================
const formatDate = (value) => {
  if (!value) return '-'
  try {
    return new Date(value).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return '-'
  }
}

const formatDateOnly = (value) => {
  if (!value) return '-'
  try {
    return new Date(value).toLocaleDateString('id-ID', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    })
  } catch {
    return '-'
  }
}

const avatarInitial = computed(() => (username.value || '?').charAt(0).toUpperCase())
const displayAvatar = computed(() => avatarPreview.value || avatarUrl.value)

onMounted(async () => {
  await refreshProfile()
  profileName.value = username.value
  if (hasPendingEmail.value) {
    emailStep.value = 'verify'
    newEmail.value = user.value?.pending_email || ''
  }
  if (!isAdmin.value) {
    await loadSubscription()
    await loadTransactions()
  }

  if (route.hash === '#langganan' && !isAdmin.value) {
    activeSection.value = 'langganan'
  }
  if (route.hash === '#pembayaran' && !isAdmin.value) {
    activeSection.value = 'pembayaran'
  }
})

onUnmounted(() => {
  if (emailTimer) clearInterval(emailTimer)
  if (avatarPreview.value) URL.revokeObjectURL(avatarPreview.value)
})
</script>

<template>
  <div class="min-h-[calc(100vh-72px)] w-full bg-well text-ink">
    <div class="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
      <div class="border-b border-edge pb-5">
        <h1 class="font-barlow text-3xl font-semibold tracking-tight text-ink">Pengaturan Akun</h1>
        <p class="mt-1 text-sm text-mist">Kelola profil, keamanan, email, dan langganan akun Anda.</p>
      </div>

      <div class="mt-6 flex flex-col gap-6 lg:flex-row">
        <aside class="shrink-0 lg:w-56">
          <nav class="flex gap-2 overflow-x-auto rounded-sm border border-edge bg-bay p-2 lg:flex-col lg:overflow-visible">
            <button
              v-for="section in sections"
              :key="section.key"
              type="button"
              class="flex shrink-0 items-center gap-2 rounded-sm px-3 py-2.5 text-left text-sm transition-colors"
              :class="
                activeSection === section.key
                  ? 'bg-well font-medium text-ink'
                  : 'text-mist hover:bg-well hover:text-ink'
              "
              @click="activeSection = section.key"
            >
              <component :is="section.icon" class="h-4 w-4 shrink-0" />
              {{ section.label }}
            </button>
          </nav>
        </aside>

        <div class="min-w-0 flex-1 space-y-4">
          <!-- ================= PROFIL ================= -->
          <section v-show="activeSection === 'profil'" class="rounded-sm border border-edge bg-bay p-5 sm:p-6">
            <div class="mb-5 border-b border-edge pb-4">
              <h2 class="font-barlow text-xl font-semibold text-ink">Profil</h2>
              <p class="mt-1 text-sm text-mist">Perbarui nama dan foto profil yang tampil di aplikasi.</p>
            </div>

            <div class="flex flex-col gap-5 sm:flex-row sm:items-center">
              <div class="relative flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-full border border-edge bg-raise">
                <img v-if="displayAvatar" :src="displayAvatar" alt="Foto profil" class="h-full w-full object-cover" />
                <span v-else class="font-barlow text-3xl font-semibold text-mist">{{ avatarInitial }}</span>
                <span v-if="isUploadingAvatar" class="absolute inset-0 flex items-center justify-center bg-black/60">
                  <Loader2 class="h-6 w-6 animate-spin text-ink" />
                </span>
              </div>

              <div class="min-w-0">
                <div class="flex flex-wrap gap-2">
                  <button
                    type="button"
                    class="inline-flex h-[44px] items-center gap-2 rounded-sm border border-edge bg-well px-4 text-sm font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
                    :disabled="isUploadingAvatar"
                    @click="pickAvatar"
                  >
                    <Camera class="h-4 w-4 text-mist" />
                    Unggah foto
                  </button>
                  <button
                    v-if="user?.avatar_updated_at"
                    type="button"
                    class="inline-flex h-[44px] items-center gap-2 rounded-sm border border-edge bg-well px-4 text-sm text-mist transition-colors hover:text-signal disabled:opacity-50"
                    :disabled="isUploadingAvatar"
                    @click="removeAvatar"
                  >
                    <X class="h-4 w-4" />
                    Hapus
                  </button>
                </div>
                <input
                  ref="avatarInput"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  class="hidden"
                  @change="onAvatarSelected"
                />
                <p class="mt-2 text-xs text-mist">PNG, JPEG, atau WEBP. Ukuran maksimal 2 MB.</p>
                <p v-if="avatarError" class="mt-1 text-xs text-signal">{{ avatarError }}</p>
              </div>
            </div>

            <form class="mt-6 max-w-md space-y-4" @submit.prevent="saveProfile">
              <div>
                <label for="profile-username" class="mb-2 block text-sm font-medium text-mist">Nama pengguna</label>
                <input
                  id="profile-username"
                  v-model="profileName"
                  type="text"
                  maxlength="50"
                  class="h-[44px] w-full rounded-sm border border-edge bg-well px-3.5 text-base text-ink outline-none focus-visible:border-signal"
                />
                <p class="mt-1 text-xs text-mist">3–50 karakter, hanya huruf, angka, atau garis bawah.</p>
              </div>

              <p v-if="profileError" class="text-sm text-signal">{{ profileError }}</p>

              <button
                type="submit"
                class="inline-flex h-[44px] items-center gap-2 rounded-sm border border-edge bg-teal-tape px-5 text-sm font-medium text-ink transition-colors hover:brightness-110 disabled:opacity-50"
                :disabled="isSavingProfile"
              >
                <Loader2 v-if="isSavingProfile" class="h-4 w-4 animate-spin" />
                <Check v-else class="h-4 w-4" />
                Simpan profil
              </button>
            </form>
          </section>

          <!-- ================= KEAMANAN ================= -->
          <section v-show="activeSection === 'keamanan'" class="space-y-4">
            <div class="rounded-sm border border-edge bg-bay p-5 sm:p-6">
              <div class="mb-5 border-b border-edge pb-4">
                <h2 class="font-barlow text-xl font-semibold text-ink">Ganti kata sandi</h2>
                <p class="mt-1 text-sm text-mist">Masukkan kata sandi lama, lalu buat kata sandi baru yang kuat.</p>
              </div>

              <form class="max-w-md space-y-4" @submit.prevent="changePassword">
                <div>
                  <label for="current-password" class="mb-2 block text-sm font-medium text-mist">Kata sandi saat ini</label>
                  <div class="relative">
                    <input
                      id="current-password"
                      v-model="currentPassword"
                      :type="showCurrentPassword ? 'text' : 'password'"
                      autocomplete="current-password"
                      class="h-[44px] w-full rounded-sm border border-edge bg-well px-3.5 pr-12 text-base text-ink outline-none focus-visible:border-signal"
                    />
                    <button
                      type="button"
                      class="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-sm text-mist hover:text-ink"
                      :aria-label="showCurrentPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'"
                      @click="showCurrentPassword = !showCurrentPassword"
                    >
                      <EyeOff v-if="showCurrentPassword" class="h-4 w-4" />
                      <Eye v-else class="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <div>
                  <label for="new-password" class="mb-2 block text-sm font-medium text-mist">Kata sandi baru</label>
                  <div class="relative">
                    <input
                      id="new-password"
                      v-model="newPassword"
                      :type="showNewPassword ? 'text' : 'password'"
                      autocomplete="new-password"
                      class="h-[44px] w-full rounded-sm border border-edge bg-well px-3.5 pr-12 text-base text-ink outline-none focus-visible:border-signal"
                    />
                    <button
                      type="button"
                      class="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-sm text-mist hover:text-ink"
                      :aria-label="showNewPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'"
                      @click="showNewPassword = !showNewPassword"
                    >
                      <EyeOff v-if="showNewPassword" class="h-4 w-4" />
                      <Eye v-else class="h-4 w-4" />
                    </button>
                  </div>

                  <div v-if="newPassword" class="mt-2">
                    <div class="flex gap-1">
                      <span
                        v-for="index in 4"
                        :key="index"
                        class="h-1.5 flex-1 rounded-full"
                        :class="index <= passwordStrength ? strengthClass : 'bg-edge'"
                      ></span>
                    </div>
                    <p class="mt-1 text-xs text-mist">Kekuatan: {{ strengthLabel }}</p>
                  </div>
                </div>

                <div>
                  <label for="confirm-password" class="mb-2 block text-sm font-medium text-mist">Konfirmasi kata sandi baru</label>
                  <input
                    id="confirm-password"
                    v-model="confirmPassword"
                    :type="showNewPassword ? 'text' : 'password'"
                    autocomplete="new-password"
                    class="h-[44px] w-full rounded-sm border border-edge bg-well px-3.5 text-base text-ink outline-none focus-visible:border-signal"
                  />
                </div>

                <p v-if="passwordError" class="text-sm text-signal">{{ passwordError }}</p>

                <button
                  type="submit"
                  class="inline-flex h-[44px] items-center gap-2 rounded-sm border border-edge bg-teal-tape px-5 text-sm font-medium text-ink transition-colors hover:brightness-110 disabled:opacity-50"
                  :disabled="isChangingPassword"
                >
                  <Loader2 v-if="isChangingPassword" class="h-4 w-4 animate-spin" />
                  <ShieldCheck v-else class="h-4 w-4" />
                  Ubah kata sandi
                </button>
              </form>
            </div>

            <div class="rounded-sm border border-edge bg-bay p-5 sm:p-6">
              <div class="mb-4 flex items-center justify-between gap-3">
                <div>
                  <h2 class="font-barlow text-lg font-semibold text-ink">Sesi login</h2>
                  <p class="mt-1 text-sm text-mist">Detail sesi yang sedang Anda gunakan saat ini.</p>
                </div>
                <Monitor class="h-5 w-5 shrink-0 text-mist" />
              </div>

              <dl class="grid gap-3 text-sm sm:grid-cols-2">
                <div class="rounded-sm border border-edge bg-well px-3 py-2.5">
                  <dt class="text-xs text-mist">Perangkat</dt>
                  <dd class="mt-0.5 text-ink">{{ browserLabel }}</dd>
                </div>
                <div class="rounded-sm border border-edge bg-well px-3 py-2.5">
                  <dt class="text-xs text-mist">Mulai sesi</dt>
                  <dd class="mt-0.5 text-ink">{{ sessionLoginAt ? formatDate(sessionLoginAt) : '-' }}</dd>
                </div>
                <div class="rounded-sm border border-edge bg-well px-3 py-2.5">
                  <dt class="text-xs text-mist">Berakhir</dt>
                  <dd class="mt-0.5 text-ink">{{ sessionExpiresAt ? formatDate(sessionExpiresAt) : '-' }}</dd>
                </div>
                <div class="rounded-sm border border-edge bg-well px-3 py-2.5">
                  <dt class="text-xs text-mist">Akun</dt>
                  <dd class="mt-0.5 text-ink">{{ user?.email || username }}</dd>
                </div>
              </dl>

              <button
                type="button"
                class="mt-4 inline-flex h-[44px] items-center gap-2 rounded-sm border border-signal/50 bg-signal/10 px-4 text-sm font-medium text-signal transition-colors hover:bg-signal/20 disabled:opacity-50"
                :disabled="isLoggingOutAll"
                @click="handleLogoutAll"
              >
                <Loader2 v-if="isLoggingOutAll" class="h-4 w-4 animate-spin" />
                <LogOut v-else class="h-4 w-4" />
                Keluar dari semua perangkat
              </button>
            </div>
          </section>

          <!-- ================= EMAIL ================= -->
          <section v-show="activeSection === 'email'" class="rounded-sm border border-edge bg-bay p-5 sm:p-6">
            <div class="mb-5 border-b border-edge pb-4">
              <h2 class="font-barlow text-xl font-semibold text-ink">Email</h2>
              <p class="mt-1 text-sm text-mist">Perubahan email baru berlaku setelah kode verifikasi dikonfirmasi.</p>
            </div>

            <div class="mb-5 rounded-sm border border-edge bg-well px-3.5 py-3">
              <p class="text-xs text-mist">Email saat ini</p>
              <p class="mt-0.5 break-all text-sm font-medium text-ink">{{ user?.email || '-' }}</p>
            </div>

            <form v-if="emailStep === 'request'" class="max-w-md space-y-4" @submit.prevent="requestEmailChange">
              <div>
                <label for="new-email" class="mb-2 block text-sm font-medium text-mist">Email baru</label>
                <input
                  id="new-email"
                  v-model="newEmail"
                  type="email"
                  autocomplete="email"
                  placeholder="nama@domain.com"
                  class="h-[44px] w-full rounded-sm border border-edge bg-well px-3.5 text-base text-ink outline-none placeholder:text-mist/50 focus-visible:border-signal"
                />
              </div>

              <p v-if="emailError" class="text-sm text-signal">{{ emailError }}</p>

              <button
                type="submit"
                class="inline-flex h-[44px] items-center gap-2 rounded-sm border border-edge bg-teal-tape px-5 text-sm font-medium text-ink transition-colors hover:brightness-110 disabled:opacity-50"
                :disabled="isRequestingEmail"
              >
                <Loader2 v-if="isRequestingEmail" class="h-4 w-4 animate-spin" />
                <Mail v-else class="h-4 w-4" />
                Kirim kode verifikasi
              </button>
            </form>

            <form v-else class="max-w-md space-y-4" @submit.prevent="verifyEmailChange">
              <div class="rounded-sm border border-ochre/40 bg-ochre/10 px-3.5 py-3 text-sm text-ochre">
                {{ emailMessage || (newEmail ? `Masukkan 6 digit kode yang dikirim ke ${newEmail}.` : 'Masukkan 6 digit kode yang dikirim ke email baru Anda.') }}
              </div>

              <div>
                <label for="email-code" class="mb-2 block text-sm font-medium text-mist">Kode verifikasi</label>
                <input
                  id="email-code"
                  v-model="emailCode"
                  type="text"
                  inputmode="numeric"
                  maxlength="6"
                  placeholder="000000"
                  class="h-[44px] w-full rounded-sm border border-edge bg-well px-3.5 text-center font-barlow text-xl tracking-[0.4em] text-ink outline-none placeholder:text-mist/40 focus-visible:border-signal"
                />
              </div>

              <p v-if="emailError" class="text-sm text-signal">{{ emailError }}</p>

              <div class="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  class="inline-flex h-[44px] items-center gap-2 rounded-sm border border-edge bg-teal-tape px-5 text-sm font-medium text-ink transition-colors hover:brightness-110 disabled:opacity-50"
                  :disabled="isVerifyingEmail"
                >
                  <Loader2 v-if="isVerifyingEmail" class="h-4 w-4 animate-spin" />
                  <Check v-else class="h-4 w-4" />
                  Verifikasi email
                </button>
                <button
                  type="button"
                  class="h-[44px] rounded-sm border border-edge bg-well px-4 text-sm text-mist transition-colors hover:text-ink disabled:opacity-50"
                  :disabled="isCancelingEmail"
                  @click="cancelEmailChange"
                >
                  Batalkan
                </button>
              </div>

              <p class="text-xs text-mist">
                <button
                  type="button"
                  class="font-medium text-ochre hover:underline disabled:text-mist disabled:no-underline"
                  :disabled="resendCountdown > 0 || isRequestingEmail"
                  @click="requestEmailChange"
                >
                  {{ resendCountdown > 0 ? `Kirim ulang (${resendCountdown} detik)` : 'Kirim ulang kode' }}
                </button>
              </p>
            </form>
          </section>

          <!-- ================= LANGGANAN ================= -->
          <section
            v-if="!isAdmin"
            v-show="activeSection === 'langganan'"
            id="langganan"
            class="rounded-sm border border-edge bg-bay p-5 sm:p-6"
          >
            <div class="mb-5 border-b border-edge pb-4">
              <h2 class="font-barlow text-xl font-semibold text-ink">Langganan</h2>
              <p class="mt-1 text-sm text-mist">Kelola paket, perpanjangan, dan kuota akun Anda.</p>
            </div>

            <div v-if="isLoadingSubscription" class="flex items-center gap-2 text-sm text-mist">
              <Loader2 class="h-4 w-4 animate-spin" />
              Memuat data langganan...
            </div>

            <template v-else>
              <div class="flex flex-col gap-4 rounded-sm border border-edge bg-well p-4 sm:flex-row sm:items-center sm:justify-between">
                <div class="flex items-center gap-3">
                  <span
                    class="flex h-11 w-11 items-center justify-center rounded-chip"
                    :class="isPremium ? 'bg-ochre/15 text-ochre' : 'bg-edge text-mist'"
                  >
                    <Sparkles class="h-5 w-5" />
                  </span>
                  <div>
                    <p class="text-xs text-mist">Paket saat ini</p>
                    <p class="font-barlow text-lg font-semibold text-ink">
                      {{ isPremium ? 'Premium' : 'Free' }}
                    </p>
                    <p class="mt-0.5 text-xs" :class="subscription?.auto_renew ? 'text-moss' : 'text-mist'">
                      {{ isPremium ? (subscription?.auto_renew ? 'Perpanjangan otomatis aktif' : 'Perpanjangan otomatis nonaktif') : '720p + watermark' }}
                    </p>
                  </div>
                </div>

                <div class="text-sm sm:text-right">
                  <p class="text-xs text-mist">
                    {{ isPremium ? 'Berakhir pada' : 'Status' }}
                  </p>
                  <p class="mt-0.5 text-ink">
                    <template v-if="isPremium">
                      {{ subscription?.is_lifetime ? 'Berlaku permanen' : formatDateOnly(subscription?.plan_expires_at || planExpiresAt) }}
                    </template>
                    <template v-else>
                      720p + watermark
                    </template>
                  </p>
                  <p v-if="isPremium && subscription?.days_remaining != null" class="mt-0.5 text-xs text-mist">
                    Sisa {{ subscription.days_remaining }} hari
                  </p>
                </div>
              </div>

              <div
                v-if="subscription?.expiry_soon"
                class="mt-3 rounded-sm border border-ochre/40 bg-ochre/10 px-3 py-2 text-xs text-ochre"
              >
                Premium berakhir dalam {{ subscription?.days_remaining }} hari. Perpanjang sekarang agar tetap 1080p tanpa watermark.
              </div>

              <div v-if="subscription?.quota" class="mt-3 grid gap-2 sm:grid-cols-2">
                <div class="rounded-sm border border-edge bg-well px-3 py-2.5 text-sm">
                  <p class="text-xs text-mist">Ekspor hari ini</p>
                  <p class="mt-0.5 font-barlow text-base text-ink">
                    {{ subscription.quota.exports_today.used }} / {{ subscription.quota.exports_today.limit }}
                  </p>
                </div>
                <div class="rounded-sm border border-edge bg-well px-3 py-2.5 text-sm">
                  <p class="text-xs text-mist">Jumlah project</p>
                  <p class="mt-0.5 font-barlow text-base text-ink">
                    {{ subscription.quota.projects.used }} / {{ subscription.quota.projects.limit }}
                  </p>
                </div>
              </div>

              <p v-if="subscriptionError" class="mt-3 text-sm text-signal">{{ subscriptionError }}</p>

              <div class="mt-4 flex flex-wrap gap-3">
                <button
                  v-if="!isPremium"
                  type="button"
                  class="inline-flex h-[44px] items-center gap-2 rounded-sm border border-brand/50 bg-brand px-5 text-sm font-semibold text-deep transition-colors hover:brightness-110"
                  @click="goToPricing"
                >
                  <Sparkles class="h-4 w-4" />
                  Upgrade ke Premium
                </button>

                <button
                  v-if="!isPremium && subscription?.trial_available"
                  type="button"
                  class="inline-flex h-[44px] items-center gap-2 rounded-sm border border-edge bg-well px-4 text-sm font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
                  :disabled="isStartingTrial"
                  @click="startTrial"
                >
                  <Loader2 v-if="isStartingTrial" class="h-4 w-4 animate-spin" />
                  <Sparkles v-else class="h-4 w-4" />
                  Coba Premium 7 hari
                </button>

                <button
                  v-if="isPremium"
                  type="button"
                  class="inline-flex h-[44px] items-center gap-2 rounded-sm border border-edge bg-well px-4 text-sm font-medium text-ink transition-colors hover:bg-edge"
                  @click="goToPricing"
                >
                  <Sparkles class="h-4 w-4" />
                  Perpanjang / Ubah paket
                </button>

                <button
                  v-if="isPremium && subscription?.auto_renew"
                  type="button"
                  class="inline-flex h-[44px] items-center gap-2 rounded-sm border border-signal/50 bg-signal/10 px-4 text-sm font-medium text-signal transition-colors hover:bg-signal/20 disabled:opacity-50"
                  :disabled="isCancelingSubscription"
                  @click="cancelAutoRenew"
                >
                  <Loader2 v-if="isCancelingSubscription" class="h-4 w-4 animate-spin" />
                  <X v-else class="h-4 w-4" />
                  Batalkan perpanjangan otomatis
                </button>
              </div>
            </template>
          </section>

          <!-- ================= RIWAYAT PEMBAYARAN ================= -->
          <section
            v-if="!isAdmin"
            v-show="activeSection === 'pembayaran'"
            id="pembayaran"
            class="rounded-sm border border-edge bg-bay p-5 sm:p-6"
          >
            <div class="mb-5 flex items-start justify-between gap-3 border-b border-edge pb-4">
              <div>
                <h2 class="font-barlow text-xl font-semibold text-ink">Riwayat pembayaran</h2>
                <p class="mt-1 text-sm text-mist">Transaksi Premium Anda (sandbox Midtrans).</p>
              </div>
              <button
                type="button"
                class="flex h-9 w-9 items-center justify-center rounded-chip text-mist transition-colors hover:bg-well hover:text-ink"
                aria-label="Muat ulang riwayat pembayaran"
                @click="loadTransactions"
              >
                <Loader2 v-if="isLoadingTransactions" class="h-4 w-4 animate-spin" />
                <ReceiptText v-else class="h-4 w-4" />
              </button>
            </div>

            <p v-if="transactionsError" class="text-sm text-signal">{{ transactionsError }}</p>
            <p v-else-if="isLoadingTransactions" class="text-sm text-mist">Memuat riwayat pembayaran...</p>
            <p
              v-else-if="transactions.length === 0"
              class="rounded-sm border border-edge bg-well px-3 py-3 text-sm text-mist"
            >
              Belum ada transaksi.
            </p>

            <div v-else class="overflow-x-auto">
              <table class="w-full border-collapse text-left text-sm">
                <thead>
                  <tr class="border-b border-edge font-mono text-xs uppercase text-mist">
                    <th class="py-2 pr-3 font-medium">Tanggal</th>
                    <th class="py-2 pr-3 font-medium">Order</th>
                    <th class="py-2 pr-3 font-medium">Paket</th>
                    <th class="py-2 pr-3 font-medium">Jumlah</th>
                    <th class="py-2 pr-3 font-medium">Status</th>
                    <th class="py-2 pr-3 font-medium">Auto-renew</th>
                    <th class="py-2 font-medium">Aksi</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-edge">
                  <tr v-for="item in transactions" :key="item.order_id">
                    <td class="py-2.5 pr-3 whitespace-nowrap text-mist">{{ formatDate(item.created_at) }}</td>
                    <td class="py-2.5 pr-3 font-mono text-xs text-ink">{{ item.order_id }}</td>
                    <td class="py-2.5 pr-3 text-ink">
                      {{ item.kind === 'trial' ? 'Trial 7 hari' : `${item.duration_months} bulan` }}
                    </td>
                    <td class="py-2.5 pr-3 whitespace-nowrap text-ink">{{ formatRupiah(item.amount) }}</td>
                    <td class="py-2.5 pr-3">
                      <span class="rounded-chip border px-1.5 py-0.5 text-[11px]" :class="paymentStatusClass(item.status)">
                        {{ paymentStatusLabel(item.status) }}
                      </span>
                    </td>
                    <td class="py-2.5 pr-3 text-mist">{{ item.auto_renew ? 'Ya' : 'Tidak' }}</td>
                    <td class="py-2.5">
                      <a
                        v-if="item.status === 'pending' && item.snap_redirect_url"
                        :href="item.snap_redirect_url"
                        target="_blank"
                        rel="noopener"
                        class="text-xs font-medium text-brand underline hover:brightness-125"
                      >
                        Bayar
                      </a>
                      <button
                        v-else-if="item.status === 'pending'"
                        type="button"
                        class="text-xs font-medium text-brand underline hover:brightness-125"
                        @click="goToPricing"
                      >
                        Lanjutkan
                      </button>
                      <span v-else class="text-xs text-mist">-</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <!-- ================= HAPUS AKUN ================= -->
          <section
            v-if="!isAdmin"
            v-show="activeSection === 'hapus'"
            class="rounded-sm border border-signal/40 bg-bay p-5 sm:p-6"
          >
            <div class="mb-4 flex items-start gap-2.5">
              <AlertTriangle class="mt-0.5 h-5 w-5 shrink-0 text-signal" />
              <div>
                <h2 class="font-barlow text-xl font-semibold text-ink">Hapus akun</h2>
                <p class="mt-1 text-sm text-mist">
                  Semua proyek, media, dan file ekspor milik akun ini akan dihapus. Akun akan dinonaktifkan dan tidak
                  bisa dipulihkan. Tindakan ini tidak dapat dibatalkan.
                </p>
              </div>
            </div>

            <form class="mt-5 max-w-md space-y-4" @submit.prevent="deleteAccount">
              <div>
                <label for="delete-password" class="mb-2 block text-sm font-medium text-mist">Kata sandi</label>
                <input
                  id="delete-password"
                  v-model="deletePassword"
                  type="password"
                  autocomplete="current-password"
                  class="h-[44px] w-full rounded-sm border border-edge bg-well px-3.5 text-base text-ink outline-none focus-visible:border-signal"
                />
              </div>

              <div>
                <label for="delete-confirm" class="mb-2 block text-sm font-medium text-mist">
                  Ketik <span class="font-mono text-ink">HAPUS</span> untuk konfirmasi
                </label>
                <input
                  id="delete-confirm"
                  v-model="deleteConfirm"
                  type="text"
                  class="h-[44px] w-full rounded-sm border border-edge bg-well px-3.5 text-base text-ink outline-none focus-visible:border-signal"
                />
              </div>

              <p v-if="deleteError" class="text-sm text-signal">{{ deleteError }}</p>

              <button
                type="submit"
                class="inline-flex h-[44px] items-center gap-2 rounded-sm border border-signal bg-signal px-5 text-sm font-semibold text-deep transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
                :disabled="!canDeleteAccount || isDeletingAccount"
              >
                <Loader2 v-if="isDeletingAccount" class="h-4 w-4 animate-spin" />
                <Trash2 v-else class="h-4 w-4" />
                Hapus akun permanen
              </button>
            </form>
          </section>
        </div>
      </div>
    </div>
  </div>
</template>
