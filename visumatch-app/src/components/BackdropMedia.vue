<script setup>
import { ref, onMounted, onUnmounted, computed } from 'vue'
import { backdrops } from '../data/backdrops'

const props = defineProps({
  className: {
    type: String,
    default: ''
  }
})

const videoRef = ref(null)
const isVideoSupported = ref(true)
const activeBackdrop = ref(null)

// Evaluasi kapabilitas perangkat dan preferensi pengguna
const evaluatePlaybackAllowance = () => {
  if (typeof window === 'undefined') return false

  // Hormati prefers-reduced-motion
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (prefersReducedMotion) return false

  // Hormati save-data connection
  const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection
  if (connection && connection.saveData) return false

  // Hanya gambar di layar lebih kecil dari 768px
  if (window.innerWidth < 768) return false

  return true
}

const handleVisibilityChange = () => {
  if (!videoRef.value) return
  if (document.hidden) {
    videoRef.value.pause()
  } else if (isVideoSupported.value && activeBackdrop.value?.video) {
    videoRef.value.play().catch(() => {
      // Abaikan bila peramban membatasi autoplay
    })
  }
}

onMounted(() => {
  isVideoSupported.value = evaluatePlaybackAllowance()

  if (backdrops && backdrops.length > 0) {
    const randomIndex = Math.floor(Math.random() * backdrops.length)
    activeBackdrop.value = backdrops[randomIndex]
  }

  document.addEventListener('visibilitychange', handleVisibilityChange)
})

onUnmounted(() => {
  document.removeEventListener('visibilitychange', handleVisibilityChange)
})

const hasMedia = computed(() => {
  return Boolean(activeBackdrop.value && (activeBackdrop.value.video || activeBackdrop.value.poster))
})
</script>

<template>
  <div class="relative w-full h-full overflow-hidden bg-well" :class="className">
    <!-- Media Video / Poster jika tersedia -->
    <template v-if="hasMedia">
      <video
        v-if="isVideoSupported && activeBackdrop.video"
        ref="videoRef"
        :src="activeBackdrop.video"
        :poster="activeBackdrop.poster"
        muted
        loop
        playsinline
        autoplay
        preload="metadata"
        class="absolute inset-0 w-full h-full object-cover select-none pointer-events-none"
      ></video>
      <img
        v-else-if="activeBackdrop.poster"
        :src="activeBackdrop.poster"
        :alt="activeBackdrop.judul || 'Latar belakang'"
        class="absolute inset-0 w-full h-full object-cover select-none pointer-events-none"
      />
    </template>

    <!-- Lapisan penutup datar satu warna well (opasitas ~0.72) BUKAN gradien -->
    <div 
      class="absolute inset-0 bg-well/75 pointer-events-none"
      aria-hidden="true"
    ></div>

    <!-- Konten di atas latar -->
    <div class="relative z-10 w-full h-full">
      <slot />
    </div>
  </div>
</template>
