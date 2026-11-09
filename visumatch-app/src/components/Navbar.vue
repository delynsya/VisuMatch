<script setup>
import { ref, computed } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import { Zap, X } from 'lucide-vue-next'
import logoImage from '../assets/Logo.png'
import { useAuth } from '../stores/auth'

const router = useRouter()
const auth = useAuth()

const isAppMode = computed(() => {
  return auth.isAuthenticated.value
})

const showUpgradeModal = ref(false)

// Tujuan logo berdasarkan status dan peran
const logoDestination = computed(() => {
  if (!auth.isAuthenticated.value) return '/'
  return auth.isAdmin.value ? '/admin' : '/dashboard'
})

const handleLogout = () => {
  auth.logout()
  router.push('/login')
}
</script>

<template>
  <header class="bg-bay border-b border-edge sticky top-0 z-50 h-[72px] select-none">
    <div class="w-full px-4 sm:px-6 h-full flex items-center justify-between gap-2 overflow-x-auto">
      
      <!-- SISI KIRI: Logo apa adanya (tinggi 42px), tanpa teks tambahan karena Logo.png sudah memuat nama VisuMatch -->
      <div class="flex items-center flex-shrink-0">
        <RouterLink 
          :to="logoDestination" 
          class="flex items-center py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal rounded-sm"
          aria-label="Beranda VisuMatch"
        >
          <img 
            :src="logoImage" 
            alt="VisuMatch" 
            class="h-8 sm:h-[42px] w-auto block" 
          />
        </RouterLink>
      </div>

      <!-- SISI KANAN: Menu & Kontrol Akun -->
      <!-- Mode Aplikasi (Sudah Login) -->
      <nav v-if="isAppMode" class="flex items-center gap-2 sm:gap-5 text-sm sm:text-base flex-shrink-0">
        
        <!-- Menu Creator -->
        <template v-if="!auth.isAdmin.value">
          <RouterLink 
            to="/dashboard" 
            class="text-mist hover:text-ink px-2 sm:px-3 py-2 rounded-sm transition-colors"
            active-class="text-ink font-medium"
          >
            Dashboard
          </RouterLink>

          <!-- Paket Free (Teks Biasa) -->
          <span class="text-mist hidden md:inline select-none">
            Paket Free
          </span>

          <!-- Tombol Upgrade ke Pro: tombol solid berlatar ink (terang) dengan teks bay, tinggi 44px, ikon Zap di kiri teks -->
          <button 
            type="button"
            @click="showUpgradeModal = true"
            class="h-[44px] px-3 sm:px-4 bg-ink hover:bg-mist text-bay font-medium rounded-sm flex items-center gap-1.5 sm:gap-2 transition-colors cursor-pointer text-sm sm:text-base whitespace-nowrap"
          >
            <Zap :size="18" class="text-bay flex-shrink-0" />
            <span>Upgrade ke Pro</span>
          </button>
        </template>

        <!-- Menu Admin -->
        <template v-else>
          <RouterLink 
            to="/admin" 
            class="text-mist hover:text-ink px-2 sm:px-3 py-2 rounded-sm transition-colors text-sm sm:text-base"
            active-class="text-ink font-medium"
          >
            Panel Admin
          </RouterLink>
        </template>

        <span class="w-[1px] h-5 bg-edge mx-1" aria-hidden="true"></span>

        <!-- Nama Pengguna -->
        <span class="text-ink font-mono tabular-nums text-sm sm:text-base hidden sm:inline">
          {{ auth.username.value }}
        </span>

        <!-- Tombol Keluar (berbentuk tombol bertepi, tinggi minimal 44px) -->
        <button 
          type="button"
          @click="handleLogout" 
          class="h-[44px] min-w-[44px] px-3 sm:px-4 bg-well hover:bg-edge text-mist hover:text-ink rounded-sm border border-edge transition-colors cursor-pointer text-sm sm:text-base flex items-center justify-center whitespace-nowrap"
        >
          Keluar
        </button>
      </nav>

      <!-- Mode Publik (Belum Login) -->
      <nav v-else class="flex items-center gap-2 sm:gap-4 text-sm sm:text-base flex-shrink-0">
        <RouterLink 
          to="/" 
          class="text-mist hover:text-ink px-2 sm:px-3 py-2 rounded-sm transition-colors"
          active-class="text-ink font-medium"
        >
          Beranda
        </RouterLink>

        <span class="w-[1px] h-5 bg-edge mx-0.5 sm:mx-1" aria-hidden="true"></span>

        <RouterLink 
          to="/login" 
          class="h-[44px] min-w-[44px] px-2.5 sm:px-4 flex items-center justify-center text-mist hover:text-ink rounded-sm transition-colors text-sm sm:text-base whitespace-nowrap"
        >
          Masuk
        </RouterLink>
        <RouterLink 
          to="/register" 
          class="h-[44px] min-w-[44px] px-3 sm:px-5 flex items-center justify-center bg-well hover:bg-edge text-ink rounded-sm border border-edge transition-colors font-medium text-sm sm:text-base whitespace-nowrap"
        >
          Daftar
        </RouterLink>
      </nav>

    </div>
  </header>

  <!-- Modal Segera Hadir Upgrade ke Pro -->
  <div 
    v-if="showUpgradeModal && !auth.isAdmin.value" 
    class="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
    role="dialog"
    aria-modal="true"
    aria-labelledby="upgrade-title"
  >
    <div class="bg-bay border border-edge rounded-sm w-full max-w-lg p-6 text-ink">
      <div class="flex items-center justify-between pb-4 border-b border-edge mb-5">
        <h2 id="upgrade-title" class="text-xl font-medium text-ink">Upgrade ke Pro</h2>
        <button 
          type="button"
          @click="showUpgradeModal = false" 
          class="h-[44px] w-[44px] flex items-center justify-center text-mist hover:text-ink cursor-pointer rounded-sm"
          aria-label="Tutup modal"
        >
          <X :size="20" />
        </button>
      </div>

      <div class="space-y-4 mb-6">
        <p class="text-base text-mist leading-relaxed">
          Fitur paket Pro sedang dalam tahap penyelesaian. Berikut perbandingan kapasitas akun:
        </p>

        <!-- Tabel Perbandingan Sederhana -->
        <div class="border border-edge rounded-sm overflow-hidden text-sm">
          <div class="grid grid-cols-3 bg-well border-b border-edge p-3 font-medium text-mist">
            <div>Kapasitas</div>
            <div class="text-center">Free</div>
            <div class="text-center text-ink font-semibold">Pro</div>
          </div>
          <div class="grid grid-cols-3 p-3 border-b border-edge items-center">
            <span class="text-mist">Resolusi ekspor</span>
            <span class="text-center text-ink">720p & 1080p</span>
            <span class="text-center text-ink font-mono">Hingga 4K</span>
          </div>
          <div class="grid grid-cols-3 p-3 border-b border-edge items-center">
            <span class="text-mist">B-Roll per menit</span>
            <span class="text-center text-ink font-mono tabular-nums">5 klip</span>
            <span class="text-center text-ink font-mono tabular-nums">Tanpa batas</span>
          </div>
          <div class="grid grid-cols-3 p-3 items-center">
            <span class="text-mist">Antrean rendering</span>
            <span class="text-center text-mist">Standar</span>
            <span class="text-center text-ink">Prioritas tinggi</span>
          </div>
        </div>
      </div>

      <div class="flex justify-end pt-2">
        <button 
          type="button"
          @click="showUpgradeModal = false" 
          class="h-[44px] px-5 bg-well hover:bg-edge text-ink text-base rounded-sm border border-edge cursor-pointer"
        >
          Tutup
        </button>
      </div>
    </div>
  </div>
</template>
