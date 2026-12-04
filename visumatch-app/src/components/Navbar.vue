<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import { ChevronDown, LogOut, Settings as SettingsIcon, Zap } from 'lucide-vue-next'
import logoImage from '../assets/Logo.png'
import { useAuth } from '../stores/auth'
import { useSettingsModal } from '../composables/useSettingsModal'

const router = useRouter()
const auth = useAuth()
const settingsModal = useSettingsModal()

const openSettings = () => {
  isMenuOpen.value = false
  settingsModal.open()
}

const isAppMode = computed(() => {
  return auth.isAuthenticated.value
})

const isMenuOpen = ref(false)
const menuRef = ref(null)

const avatarInitial = computed(() => {
  const name = auth.username.value || ''
  return name.charAt(0).toUpperCase() || '?'
})

const expiryDays = computed(() => {
  const expiresAt = auth.user.value?.plan_expires_at
  if (!expiresAt || !auth.isPremium.value) return null
  const time = new Date(expiresAt).getTime()
  if (!Number.isFinite(time)) return null
  return Math.max(0, Math.ceil((time - Date.now()) / (24 * 60 * 60 * 1000)))
})

const showExpiryBanner = computed(
  () => expiryDays.value !== null && expiryDays.value <= 3,
)

// Tujuan logo berdasarkan status dan peran
const logoDestination = computed(() => {
  if (!auth.isAuthenticated.value) return '/'
  return auth.isAdmin.value ? '/admin' : '/dashboard'
})

const handleLogout = () => {
  isMenuOpen.value = false
  auth.logout()
  router.push('/login')
}

const handleClickOutside = (event) => {
  if (!isMenuOpen.value) return
  if (menuRef.value && !menuRef.value.contains(event.target)) {
    isMenuOpen.value = false
  }
}

onMounted(() => document.addEventListener('click', handleClickOutside))
onUnmounted(() => document.removeEventListener('click', handleClickOutside))
</script>

<template>
  <header class="bg-bay border-b border-edge sticky top-0 z-50 h-[72px] select-none">
    <div class="w-full px-4 sm:px-6 h-full flex items-center justify-between gap-2 overflow-visible">
      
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

          <!-- Paket saat ini -->
          <span class="text-mist hidden md:inline select-none">
            {{ auth.isPremium.value ? 'Paket Premium' : 'Paket Free' }}
          </span>

          <!-- Tombol Upgrade ke Pro -->
          <RouterLink
            v-if="!auth.isPremium.value"
            to="/pricing"
            class="h-[44px] px-3 sm:px-4 bg-ink hover:bg-mist text-bay font-medium rounded-sm flex items-center gap-1.5 sm:gap-2 transition-colors cursor-pointer text-sm sm:text-base whitespace-nowrap"
          >
            <Zap :size="18" class="text-bay flex-shrink-0" />
            <span>Upgrade ke Pro</span>
          </RouterLink>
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

        <!-- Menu Avatar -->
        <div ref="menuRef" class="relative">
          <button
            type="button"
            class="flex h-[44px] items-center gap-2 rounded-sm border border-transparent px-1.5 text-sm text-ink transition-colors hover:border-edge hover:bg-well"
            :aria-expanded="isMenuOpen"
            aria-haspopup="menu"
            @click.stop="isMenuOpen = !isMenuOpen"
          >
            <span class="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-edge bg-raise text-xs font-semibold text-ink">
              <img
                v-if="auth.avatarUrl.value"
                :src="auth.avatarUrl.value"
                alt="Foto profil"
                class="h-full w-full object-cover"
              />
              <span v-else>{{ avatarInitial }}</span>
            </span>
            <span class="hidden font-mono text-sm tabular-nums sm:inline">
              {{ auth.username.value }}
            </span>
            <ChevronDown class="h-4 w-4 shrink-0 text-mist transition-transform" :class="{ 'rotate-180': isMenuOpen }" />
          </button>

          <div
            v-if="isMenuOpen"
            class="absolute right-0 top-full z-50 mt-2 w-56 overflow-hidden rounded-sm border border-edge bg-bay shadow-lg"
            role="menu"
          >
            <div class="border-b border-edge px-3 py-2.5">
              <p class="truncate text-sm font-medium text-ink">{{ auth.username.value }}</p>
              <p class="mt-0.5 text-xs text-mist">
                {{ auth.isPremium.value ? 'Paket Premium' : 'Paket Free' }}
              </p>
            </div>
            <button
              type="button"
              class="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm text-ink transition-colors hover:bg-well"
              role="menuitem"
              @click="openSettings"
            >
              <SettingsIcon class="h-4 w-4 text-mist" />
              Pengaturan Akun
            </button>
            <button
              type="button"
              class="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm text-mist transition-colors hover:bg-well hover:text-ink"
              role="menuitem"
              @click="handleLogout"
            >
              <LogOut class="h-4 w-4" />
              Keluar
            </button>
          </div>
        </div>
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

  <div
    v-if="isAppMode && showExpiryBanner"
    class="flex items-center justify-between gap-3 border-b border-ochre/40 bg-ochre/10 px-4 py-2 text-xs text-ochre sm:px-6"
    role="status"
  >
    <span>
      Premium Anda berakhir dalam {{ expiryDays }} hari. Perpanjang agar tetap 1080p tanpa watermark.
    </span>
    <RouterLink to="/pricing" class="shrink-0 font-medium underline hover:brightness-125">
      Perpanjang
    </RouterLink>
  </div>
</template>
