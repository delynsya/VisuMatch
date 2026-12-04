<script setup>
import { ref } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import { useAuth } from '../stores/auth'
import { showToast } from '../toast'
import { api } from '../api'
import { useTrialOffer } from '../composables/useTrialOffer'

const router = useRouter()
const auth = useAuth()
const { offerAfterLogin } = useTrialOffer()

const identifier = ref('') // username or email
const password = ref('')
const showPassword = ref(false)
const isSubmitting = ref(false)
const errorMessage = ref('')

// Unverified state
const unverifiedEmail = ref('')
const isResending = ref(false)

const handleLogin = async () => {
  if (!identifier.value.trim() || !password.value) return
  isSubmitting.value = true
  errorMessage.value = ''
  unverifiedEmail.value = ''

  try {
    const data = await auth.login(identifier.value.trim(), password.value)
    showToast('Berhasil masuk ke VisuMatch', 'success')
    
    // Direct role separation: Admin -> /admin, Creator -> /dashboard
    if (auth.isAdmin.value || data?.user?.role === 'Admin') {
      router.push('/admin')
    } else {
      router.push('/dashboard')
      // Offer the one-time Premium trial on every fresh login for Free users.
      void offerAfterLogin()
    }
  } catch (err) {
    const errCode = err?.data?.error?.code
    const errMsg = err?.data?.error?.message

    if (err?.status === 403 || errCode === 'EMAIL_NOT_VERIFIED') {
      const targetEmail = identifier.value.includes('@') ? identifier.value.trim() : ''
      unverifiedEmail.value = targetEmail
      errorMessage.value = 'Akun belum diverifikasi. Masukkan kode OTP yang dikirim ke email Anda.'
      
      router.push({
        path: '/verify-email',
        query: targetEmail ? { email: targetEmail } : {},
      })
      return
    }

    if (errCode === 'INVALID_CREDENTIALS' || err?.status === 401) {
      errorMessage.value = 'Nama pengguna atau kata sandi tidak cocok. Periksa kembali entri Anda.'
    } else {
      errorMessage.value = errMsg || 'Gagal masuk. Periksa koneksi jaringan dan coba lagi.'
    }
  } finally {
    isSubmitting.value = false
  }
}

const handleResendForUnverified = async () => {
  if (!unverifiedEmail.value || isResending.value) return
  isResending.value = true
  try {
    await api.resendCode(unverifiedEmail.value)
    showToast('Kode verifikasi baru berhasil dikirim ke email Anda', 'success')
  } catch (e) {
    // Handled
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
          <h1 class="text-3xl font-semibold font-barlow text-ink tracking-tight">Masuk ke akun</h1>
          <p class="text-base text-mist mt-2">Akses proyek video dan timeline penyuntingan Anda.</p>
        </div>

        <!-- Banner Kesalahan -->
        <div 
          v-if="errorMessage" 
          class="mb-6 p-4 bg-well border border-signal text-sm text-ink rounded-sm space-y-2"
          role="alert"
        >
          <div class="leading-relaxed">{{ errorMessage }}</div>
          <div v-if="unverifiedEmail" class="pt-2 border-t border-edge flex items-center justify-between text-xs">
            <RouterLink 
              :to="{ path: '/verify-email', query: { email: unverifiedEmail } }" 
              class="text-ochre hover:underline font-medium"
            >
              Verifikasi akun sekarang
            </RouterLink>
            <button 
              type="button" 
              @click="handleResendForUnverified" 
              :disabled="isResending" 
              class="text-mist hover:text-ink cursor-pointer disabled:opacity-50"
            >
              {{ isResending ? 'Mengirim...' : 'Kirim ulang OTP' }}
            </button>
          </div>
        </div>

        <form @submit.prevent="handleLogin" class="space-y-5">
          <!-- Input Username atau Email (label di atas kolom, tanpa ikon di dalam kolom) -->
          <div>
            <label for="login-identifier" class="block text-sm font-medium text-mist mb-2">
              Nama pengguna atau email
            </label>
            <input 
              id="login-identifier"
              v-model="identifier" 
              type="text" 
              required 
              autocomplete="username"
              placeholder="Masukkan nama pengguna atau email" 
              class="w-full h-[44px] px-3.5 bg-well border border-edge rounded-sm text-ink text-base placeholder:text-mist/50 outline-none focus-visible:border-signal" 
            />
          </div>
          
          <!-- Input Kata Sandi (label di atas kolom, tanpa ikon di dalam kolom) -->
          <div>
            <div class="flex items-center justify-between mb-2">
              <label for="login-password" class="block text-sm font-medium text-mist">
                Kata sandi
              </label>
              <button 
                type="button" 
                @click="showPassword = !showPassword" 
                class="text-xs text-mist hover:text-ink cursor-pointer"
                tabindex="-1"
              >
                {{ showPassword ? 'Sembunyikan sandi' : 'Tampilkan sandi' }}
              </button>
            </div>
            <input 
              id="login-password"
              v-model="password" 
              :type="showPassword ? 'text' : 'password'" 
              required 
              autocomplete="current-password"
              placeholder="Masukkan kata sandi" 
              class="w-full h-[44px] px-3.5 bg-well border border-edge rounded-sm text-ink text-base placeholder:text-mist/50 outline-none focus-visible:border-signal" 
            />
          </div>

          <!-- Tombol Aksi (Tinggi 44px, tanpa panah, tanpa emoji) -->
          <button 
            type="submit" 
            :disabled="isSubmitting" 
            class="w-full h-[44px] bg-teal-tape hover:brightness-110 text-ink text-base font-medium rounded-sm border border-edge transition-colors cursor-pointer disabled:opacity-50 flex items-center justify-center mt-2"
          >
            {{ isSubmitting ? 'Memproses masuk...' : 'Masuk ke akun' }}
          </button>
        </form>

        <div class="mt-8 pt-6 border-t border-edge text-sm text-mist">
          Belum memiliki akun?
          <RouterLink to="/register" class="text-ink hover:underline font-medium ml-1">
            Daftar akun baru
          </RouterLink>
        </div>
      </div>

      <div class="mt-10 pt-4 border-t border-edge text-xs text-mist font-mono">
        SESI TERENKRIPSI • VISUMATCH WORKSPACE
      </div>
    </div>

    <!-- SISI KANAN LAYAR LEBAR: Potongan penggaris timeline statis dengan timecode sebagai satu-satunya elemen visual -->
    <div class="hidden lg:flex flex-1 flex-col justify-between bg-well p-12 overflow-hidden select-none">
      
      <!-- Kepala Header Panel Statis -->
      <div class="flex items-center justify-between border-b border-edge pb-5">
        <div>
          <span class="text-xs text-mist font-mono uppercase block mb-1">Timecode Playhead</span>
          <span class="font-barlow text-4xl text-ink font-bold tabular-nums tracking-wider">00:00:00:00</span>
        </div>
        <div class="text-right">
          <span class="text-xs text-mist font-mono uppercase block mb-1">Format Standar</span>
          <span class="font-barlow text-base text-mist tabular-nums">SMPTE 29.97 fps • NLE Ready</span>
        </div>
      </div>

      <!-- Penggaris Timeline Statis -->
      <div class="my-auto py-12 border-y border-edge bg-bay">
        <div class="relative h-10 border-b border-edge font-barlow text-sm text-mist tabular-nums overflow-hidden flex items-end">
          <div class="w-1/6 border-l border-mist/40 pl-2 pb-1">00:00:00:00</div>
          <div class="w-1/6 border-l border-edge pl-2 pb-1">00:00:15:00</div>
          <div class="w-1/6 border-l border-mist/40 pl-2 pb-1">00:00:30:00</div>
          <div class="w-1/6 border-l border-edge pl-2 pb-1">00:00:45:00</div>
          <div class="w-1/6 border-l border-mist/40 pl-2 pb-1">00:01:00:00</div>
          <div class="w-1/6 border-l border-edge pl-2 pb-1">00:01:15:00</div>
          
          <!-- Playhead Signal -->
          <div class="absolute left-0 top-0 bottom-0 w-[2px] bg-signal">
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

      <!-- Kaki Panel Statis -->
      <div class="flex items-center justify-between text-xs text-mist font-mono border-t border-edge pt-5">
        <span>TIMELINE RULER CALIBRATION</span>
        <span class="tabular-nums">RESOLUTION 1920x1080</span>
      </div>

    </div>
  </div>
</template>
