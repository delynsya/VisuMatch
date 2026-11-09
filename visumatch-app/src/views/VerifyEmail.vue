<script setup>
import { ref, computed, onMounted, onUnmounted, nextTick } from 'vue'
import { useRoute, useRouter, RouterLink } from 'vue-router'
import { api } from '../api'
import { useAuth } from '../stores/auth'
import { showToast } from '../toast'

const route = useRoute()
const router = useRouter()
const auth = useAuth()

const email = ref(route.query.email || '')
const digits = ref(['', '', '', '', '', ''])
const inputRefs = ref([])

const isVerifying = ref(false)
const isResending = ref(false)
const resendCountdown = ref(60)
let timer = null

const errorMessage = ref('')
const successMessage = ref('')

const isCodeComplete = computed(() => {
  return digits.value.every(d => d.trim().length === 1)
})

const startCountdown = (duration = 60) => {
  if (timer) clearInterval(timer)
  resendCountdown.value = duration
  timer = setInterval(() => {
    if (resendCountdown.value > 0) {
      resendCountdown.value -= 1
    } else {
      clearInterval(timer)
      timer = null
    }
  }, 1000)
}

onMounted(() => {
  startCountdown(60)
  nextTick(() => {
    if (inputRefs.value[0]) {
      inputRefs.value[0].focus()
    }
  })
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
})

const handleInput = (index, event) => {
  const value = event.target.value
  errorMessage.value = ''

  if (value.length > 0) {
    const lastChar = value.slice(-1)
    if (/^[0-9]$/.test(lastChar)) {
      digits.value[index] = lastChar
      if (index < 5 && inputRefs.value[index + 1]) {
        inputRefs.value[index + 1].focus()
      }
    } else {
      digits.value[index] = ''
    }
  } else {
    digits.value[index] = ''
  }

  if (isCodeComplete.value) {
    handleVerify()
  }
}

const handleKeyDown = (index, event) => {
  if (event.key === 'Backspace') {
    if (!digits.value[index] && index > 0 && inputRefs.value[index - 1]) {
      inputRefs.value[index - 1].focus()
      digits.value[index - 1] = ''
    } else {
      digits.value[index] = ''
    }
  } else if (event.key === 'ArrowLeft' && index > 0) {
    inputRefs.value[index - 1]?.focus()
  } else if (event.key === 'ArrowRight' && index < 5) {
    inputRefs.value[index + 1]?.focus()
  }
}

const handlePaste = (event) => {
  event.preventDefault()
  const pasted = (event.clipboardData || window.clipboardData).getData('text').trim()
  if (!pasted) return

  const numbers = pasted.replace(/\D/g, '').slice(0, 6).split('')
  numbers.forEach((num, i) => {
    if (i < 6) {
      digits.value[i] = num
    }
  })

  const nextFocusIndex = Math.min(numbers.length, 5)
  inputRefs.value[nextFocusIndex]?.focus()

  if (isCodeComplete.value) {
    handleVerify()
  }
}

const handleVerify = async () => {
  if (!email.value) {
    errorMessage.value = 'Alamat email belum diisi. Masukkan alamat email Anda.'
    showToast(errorMessage.value, 'error')
    return
  }

  const code = digits.value.join('')
  if (code.length !== 6) {
    errorMessage.value = 'Masukkan 6 digit kode verifikasi dengan lengkap.'
    return
  }

  isVerifying.value = true
  errorMessage.value = ''
  successMessage.value = ''

  try {
    const data = await api.verifyEmail(email.value, code)
    if (data.token && data.user) {
      auth.setAuth(data.token, data.user)
      showToast('Email terverifikasi. Selamat datang.', 'success')

      if (data.user.role === 'Admin') {
        router.push('/admin')
      } else {
        router.push('/dashboard')
      }
    }
  } catch (err) {
    const errCode = err?.data?.error?.code
    const errMsg = err?.data?.error?.message

    if (errCode === 'TOO_MANY_ATTEMPTS' || err?.status === 429) {
      errorMessage.value = errMsg || 'Batas percobaan terlampaui. Minta kode verifikasi baru.'
    } else if (errCode === 'CODE_EXPIRED') {
      errorMessage.value = errMsg || 'Kode verifikasi kedaluwarsa. Minta pengiriman ulang kode baru.'
    } else if (errCode === 'INVALID_CODE') {
      errorMessage.value = errMsg || 'Kode verifikasi tidak sesuai. Periksa kembali angka yang dimasukkan.'
    } else {
      errorMessage.value = errMsg || 'Verifikasi gagal. Periksa koneksi jaringan dan coba lagi.'
    }
  } finally {
    isVerifying.value = false
  }
}

const handleResend = async () => {
  if (resendCountdown.value > 0 || isResending.value) return
  if (!email.value) {
    errorMessage.value = 'Alamat email belum ditentukan.'
    return
  }

  isResending.value = true
  errorMessage.value = ''
  successMessage.value = ''

  try {
    const res = await api.resendCode(email.value)
    successMessage.value = res.message || 'Kode verifikasi baru telah dikirim ke email.'
    showToast(successMessage.value, 'success')
    startCountdown(60)
  } catch (err) {
    const errCode = err?.data?.error?.code
    const errMsg = err?.data?.error?.message

    if (errCode === 'RESEND_TOO_SOON') {
      errorMessage.value = errMsg || 'Tunggu 60 detik sebelum meminta kode baru.'
    } else if (errCode === 'RATE_LIMIT_EXCEEDED') {
      errorMessage.value = errMsg || 'Batas pengiriman kode tercapai (maksimal 5 kali per jam).'
    } else {
      errorMessage.value = errMsg || 'Gagal mengirim kode verifikasi. Coba beberapa saat lagi.'
    }
  } finally {
    isResending.value = false
  }
}
</script>

<template>
  <div class="min-h-[calc(100vh-72px)] flex flex-col lg:flex-row bg-well text-ink">
    
    <!-- SISI KIRI: Formulir rata kiri pada kolom sempit -->
    <div class="w-full lg:w-[480px] flex-shrink-0 p-8 sm:p-12 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-edge bg-bay">
      <div>
        <div class="mb-8">
          <h1 class="text-3xl font-semibold font-barlow text-ink tracking-tight">Verifikasi email</h1>
          <p class="text-base text-mist mt-2 leading-relaxed">
            Masukkan 6 digit kode OTP yang telah dikirim ke:
            <span class="text-ink font-mono block mt-1 break-all">{{ email || '(alamat email belum diisi)' }}</span>
          </p>
        </div>

        <!-- Input Email manual jika query URL kosong -->
        <div v-if="!email" class="mb-5">
          <label for="verify-email-input" class="block text-sm font-medium text-mist mb-2">
            Alamat email terdaftar
          </label>
          <input 
            id="verify-email-input"
            v-model="email" 
            type="email" 
            required
            placeholder="nama@domain.com" 
            class="w-full h-[44px] px-3.5 bg-well border border-edge rounded-sm text-ink text-base outline-none focus-visible:border-signal"
          />
        </div>

        <!-- Banner Error -->
        <div 
          v-if="errorMessage" 
          class="mb-6 p-4 bg-well border border-signal text-sm text-ink rounded-sm"
          role="alert"
        >
          {{ errorMessage }}
        </div>

        <!-- Banner Sukses -->
        <div 
          v-if="successMessage" 
          class="mb-6 p-4 bg-well border border-moss text-sm text-ink rounded-sm"
          role="status"
        >
          {{ successMessage }}
        </div>

        <!-- 6 Kotak Berukuran Seragam (minimal area sentuh 44x44px) -->
        <div class="mb-6">
          <label class="block text-sm font-medium text-mist mb-3">Kode verifikasi (6 angka)</label>
          <div class="grid grid-cols-6 gap-2.5" @paste="handlePaste">
            <input
              v-for="(digit, idx) in digits"
              :key="idx"
              :ref="el => inputRefs[idx] = el"
              type="text"
              inputmode="numeric"
              maxlength="2"
              :value="digit"
              :aria-label="'Digit kode ke-' + (idx + 1)"
              @input="handleInput(idx, $event)"
              @keydown="handleKeyDown(idx, $event)"
              class="w-full h-[52px] min-w-[44px] text-center text-2xl font-semibold font-barlow tabular-nums rounded-sm bg-well border border-edge text-ink outline-none focus-visible:border-signal"
            />
          </div>
        </div>

        <!-- Tombol Verifikasi (Tinggi minimal 44px) -->
        <button
          type="button"
          @click="handleVerify"
          :disabled="isVerifying || !isCodeComplete"
          class="w-full h-[44px] bg-teal-tape hover:brightness-110 text-ink text-base font-medium rounded-sm border border-edge transition-colors cursor-pointer disabled:opacity-50 flex items-center justify-center"
        >
          {{ isVerifying ? 'Memverifikasi kode...' : 'Verifikasi kode' }}
        </button>

        <!-- Kirim Ulang Kode -->
        <div class="mt-8 pt-6 border-t border-edge flex items-center justify-between text-sm">
          <span class="text-mist">Tidak menerima kode?</span>
          <button
            type="button"
            @click="handleResend"
            :disabled="resendCountdown > 0 || isResending"
            class="text-ochre hover:underline disabled:text-mist cursor-pointer disabled:no-underline font-medium"
          >
            <span v-if="resendCountdown > 0">Kirim ulang ({{ resendCountdown }} detik)</span>
            <span v-else>{{ isResending ? 'Mengirim ulang...' : 'Kirim ulang kode' }}</span>
          </button>
        </div>

        <div class="mt-4 text-sm">
          <RouterLink to="/login" class="text-mist hover:text-ink">
            Kembali ke halaman masuk
          </RouterLink>
        </div>
      </div>

      <div class="mt-10 pt-4 border-t border-edge text-xs text-mist font-mono">
        VERIFIKASI IDENTITAS • KODE SATU KALI PAKAI
      </div>
    </div>

    <!-- SISI KANAN LAYAR LEBAR: Potongan penggaris timeline statis dengan timecode -->
    <div class="hidden lg:flex flex-1 flex-col justify-between bg-well p-12 overflow-hidden select-none">
      
      <div class="flex items-center justify-between border-b border-edge pb-5">
        <div>
          <span class="text-xs text-mist font-mono uppercase block mb-1">Timecode Playhead</span>
          <span class="font-barlow text-4xl text-ink font-bold tabular-nums tracking-wider">00:00:10:00</span>
        </div>
        <div class="text-right">
          <span class="text-xs text-mist font-mono uppercase block mb-1">Status Verifikasi</span>
          <span class="font-barlow text-base text-ochre tabular-nums">Pemeriksaan Keamanan</span>
        </div>
      </div>

      <!-- Penggaris Timeline Statis -->
      <div class="my-auto py-12 border-y border-edge bg-bay">
        <div class="relative h-10 border-b border-edge font-barlow text-sm text-mist tabular-nums overflow-hidden flex items-end">
          <div class="w-1/6 border-l border-mist/40 pl-2 pb-1">00:00:00:00</div>
          <div class="w-1/6 border-l border-edge pl-2 pb-1">00:00:02:00</div>
          <div class="w-1/6 border-l border-mist/40 pl-2 pb-1">00:00:04:00</div>
          <div class="w-1/6 border-l border-edge pl-2 pb-1">00:00:06:00</div>
          <div class="w-1/6 border-l border-mist/40 pl-2 pb-1">00:00:08:00</div>
          <div class="w-1/6 border-l border-edge pl-2 pb-1">00:00:10:00</div>
          
          <div class="absolute left-[85%] top-0 bottom-0 w-[2px] bg-signal">
            <div class="w-0 h-0 border-l-[4px] border-l-transparent border-r-[4px] border-r-transparent border-t-[6px] border-t-signal -ml-[3px]"></div>
          </div>
        </div>

        <div class="mt-5 space-y-3 font-mono text-sm px-2">
          <div class="flex items-center gap-3">
            <span class="w-10 text-mist text-right font-barlow text-base">V2</span>
            <div class="flex-1 h-8 bg-well border border-edge rounded-[2px] relative flex items-center px-3">
              <span class="text-xs text-mist">Track B-Roll</span>
            </div>
          </div>
          <div class="flex items-center gap-3">
            <span class="w-10 text-mist text-right font-barlow text-base">A1</span>
            <div class="flex-1 h-8 bg-well border border-edge rounded-[2px] relative flex items-center px-3">
              <span class="text-xs text-mist">Track A-Roll</span>
            </div>
          </div>
        </div>
      </div>

      <div class="flex items-center justify-between text-xs text-mist font-mono border-t border-edge pt-5">
        <span>TIMELINE RULER CALIBRATION</span>
        <span class="tabular-nums">RESOLUTION 1920x1080</span>
      </div>

    </div>
  </div>
</template>
