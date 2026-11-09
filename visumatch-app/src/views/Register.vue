<script setup>
import { ref } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import { api } from '../api'
import { showToast } from '../toast'

const router = useRouter()

const username = ref('')
const email = ref('')
const password = ref('')
const confirmPassword = ref('')

const showPassword = ref(false)
const showConfirmPassword = ref(false)

const isSubmitting = ref(false)
const generalError = ref('')

// Kesalahan inline per kolom
const fieldErrors = ref({
  username: '',
  email: '',
  password: '',
  confirmPassword: ''
})

const validateFields = () => {
  let isValid = true
  fieldErrors.value = {
    username: '',
    email: '',
    password: '',
    confirmPassword: ''
  }

  const u = username.value.trim()
  if (!u || u.length < 3) {
    fieldErrors.value.username = 'Nama pengguna minimal 3 karakter.'
    isValid = false
  } else if (!/^[a-zA-Z0-9_]+$/.test(u)) {
    fieldErrors.value.username = 'Nama pengguna hanya boleh berisi huruf, angka, atau garis bawah.'
    isValid = false
  }

  const em = email.value.trim()
  if (!em || !em.includes('@') || !em.includes('.')) {
    fieldErrors.value.email = 'Format alamat email tidak valid.'
    isValid = false
  }

  const p = password.value
  if (!p || p.length < 8) {
    fieldErrors.value.password = 'Kata sandi minimal 8 karakter.'
    isValid = false
  } else if (!/^(?=.*[a-zA-Z])(?=.*\d)/.test(p)) {
    fieldErrors.value.password = 'Kata sandi harus memuat kombinasi huruf dan angka.'
    isValid = false
  }

  if (p !== confirmPassword.value) {
    fieldErrors.value.confirmPassword = 'Konfirmasi kata sandi tidak cocok.'
    isValid = false
  }

  return isValid
}

const handleRegister = async () => {
  generalError.value = ''
  
  if (!validateFields()) {
    return
  }

  isSubmitting.value = true
  try {
    const res = await api.register(username.value.trim(), email.value.trim(), password.value)
    showToast(res.message || 'Pendaftaran berhasil. Kode verifikasi dikirim.', 'success')
    router.push({
      path: '/verify-email',
      query: { email: email.value.trim() },
    })
  } catch (err) {
    const errCode = err?.data?.error?.code
    const errMsg = err?.data?.error?.message

    if (errCode === 'USERNAME_TAKEN') {
      fieldErrors.value.username = 'Nama pengguna sudah terpakai. Pilih nama lain.'
    } else if (errCode === 'EMAIL_TAKEN') {
      fieldErrors.value.email = 'Alamat email sudah terdaftar. Masuk ke akun Anda.'
    } else if (errCode === 'RESEND_TOO_SOON') {
      generalError.value = errMsg || 'Tunggu 60 detik sebelum meminta kode baru.'
    } else {
      generalError.value = errMsg || 'Terjadi kesalahan saat pendaftaran. Periksa koneksi dan coba lagi.'
    }
  } finally {
    isSubmitting.value = false
  }
}
</script>

<template>
  <div class="min-h-[calc(100vh-72px)] flex flex-col lg:flex-row bg-well text-ink">
    
    <!-- SISI KIRI: Formulir rata kiri pada kolom sempit -->
    <div class="w-full lg:w-[480px] flex-shrink-0 p-8 sm:p-12 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-edge bg-bay">
      <div>
        <div class="mb-8">
          <h1 class="text-3xl font-semibold font-barlow text-ink tracking-tight">Daftar akun baru</h1>
          <p class="text-base text-mist mt-2">Buat akun untuk memulai penyusunan klip dan proyek video.</p>
        </div>

        <!-- Banner General Error jika ada -->
        <div 
          v-if="generalError" 
          class="mb-6 p-4 bg-well border border-signal text-sm text-ink rounded-sm"
          role="alert"
        >
          {{ generalError }}
        </div>

        <form @submit.prevent="handleRegister" class="space-y-4">
          <!-- Username (label di atas kolom isian, tanpa ikon di dalam kolom) -->
          <div>
            <label for="reg-username" class="block text-sm font-medium text-mist mb-2">Nama pengguna</label>
            <input 
              id="reg-username"
              v-model="username" 
              type="text" 
              required 
              autocomplete="username"
              placeholder="Contoh: editor_video" 
              class="w-full h-[44px] px-3.5 bg-well border rounded-sm text-ink text-base placeholder:text-mist/50 outline-none"
              :class="fieldErrors.username ? 'border-signal' : 'border-edge focus-visible:border-signal'"
            />
            <p v-if="fieldErrors.username" class="mt-1.5 text-xs text-signal">
              {{ fieldErrors.username }}
            </p>
          </div>

          <!-- Email (label di atas kolom isian, tanpa ikon di dalam kolom) -->
          <div>
            <label for="reg-email" class="block text-sm font-medium text-mist mb-2">Alamat email</label>
            <input 
              id="reg-email"
              v-model="email" 
              type="email" 
              required 
              autocomplete="email"
              placeholder="nama@domain.com" 
              class="w-full h-[44px] px-3.5 bg-well border rounded-sm text-ink text-base placeholder:text-mist/50 outline-none"
              :class="fieldErrors.email ? 'border-signal' : 'border-edge focus-visible:border-signal'"
            />
            <p v-if="fieldErrors.email" class="mt-1.5 text-xs text-signal">
              {{ fieldErrors.email }}
            </p>
          </div>
          
          <!-- Kata Sandi -->
          <div>
            <div class="flex items-center justify-between mb-2">
              <label for="reg-password" class="block text-sm font-medium text-mist">Kata sandi</label>
              <button 
                type="button" 
                @click="showPassword = !showPassword" 
                class="text-xs text-mist hover:text-ink cursor-pointer"
                tabindex="-1"
              >
                {{ showPassword ? 'Sembunyikan' : 'Perlihatkan' }}
              </button>
            </div>
            <input 
              id="reg-password"
              v-model="password" 
              :type="showPassword ? 'text' : 'password'" 
              required 
              autocomplete="new-password"
              placeholder="Minimal 8 karakter huruf dan angka" 
              class="w-full h-[44px] px-3.5 bg-well border rounded-sm text-ink text-base placeholder:text-mist/50 outline-none"
              :class="fieldErrors.password ? 'border-signal' : 'border-edge focus-visible:border-signal'"
            />
            <p v-if="fieldErrors.password" class="mt-1.5 text-xs text-signal">
              {{ fieldErrors.password }}
            </p>
          </div>

          <!-- Konfirmasi Kata Sandi -->
          <div>
            <div class="flex items-center justify-between mb-2">
              <label for="reg-confirm" class="block text-sm font-medium text-mist">Konfirmasi kata sandi</label>
              <button 
                type="button" 
                @click="showConfirmPassword = !showConfirmPassword" 
                class="text-xs text-mist hover:text-ink cursor-pointer"
                tabindex="-1"
              >
                {{ showConfirmPassword ? 'Sembunyikan' : 'Perlihatkan' }}
              </button>
            </div>
            <input 
              id="reg-confirm"
              v-model="confirmPassword" 
              :type="showConfirmPassword ? 'text' : 'password'" 
              required 
              autocomplete="new-password"
              placeholder="Ulangi kata sandi" 
              class="w-full h-[44px] px-3.5 bg-well border rounded-sm text-ink text-base placeholder:text-mist/50 outline-none"
              :class="fieldErrors.confirmPassword ? 'border-signal' : 'border-edge focus-visible:border-signal'"
            />
            <p v-if="fieldErrors.confirmPassword" class="mt-1.5 text-xs text-signal">
              {{ fieldErrors.confirmPassword }}
            </p>
          </div>

          <!-- Tombol Daftar (Tinggi 44px, tanpa panah, tanpa emoji) -->
          <button 
            type="submit" 
            :disabled="isSubmitting" 
            class="w-full h-[44px] bg-teal-tape hover:brightness-110 text-ink text-base font-medium rounded-sm border border-edge transition-colors cursor-pointer disabled:opacity-50 mt-4 flex items-center justify-center"
          >
            {{ isSubmitting ? 'Mendaftarkan akun...' : 'Daftar sekarang' }}
          </button>
        </form>

        <div class="mt-8 pt-6 border-t border-edge text-sm text-mist">
          Sudah memiliki akun?
          <RouterLink to="/login" class="text-ink hover:underline font-medium ml-1">
            Masuk di sini
          </RouterLink>
        </div>
      </div>

      <div class="mt-10 pt-4 border-t border-edge text-xs text-mist font-mono">
        REGISTRASI PENGGUNA • ENKRIPSI IDENTITAS
      </div>
    </div>

    <!-- SISI KANAN LAYAR LEBAR: Potongan penggaris timeline statis dengan timecode -->
    <div class="hidden lg:flex flex-1 flex-col justify-between bg-well p-12 overflow-hidden select-none">
      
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

      <div class="flex items-center justify-between text-xs text-mist font-mono border-t border-edge pt-5">
        <span>TIMELINE RULER CALIBRATION</span>
        <span class="tabular-nums">RESOLUTION 1920x1080</span>
      </div>

    </div>
  </div>
</template>
