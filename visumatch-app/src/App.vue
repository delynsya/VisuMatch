<script setup>
import { computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import Navbar from './components/Navbar.vue'
import Footer from './components/Footer.vue'
import SettingsModal from './components/SettingsModal.vue'
import TrialOfferModal from './components/TrialOfferModal.vue'
import { toastState, removeToast } from './toast'
import { useTrialOffer } from './composables/useTrialOffer'

const route = useRoute()
const { maybeOffer } = useTrialOffer()

onMounted(() => {
  void maybeOffer()
})

// Sembunyikan Footer di halaman Workspace dan Admin untuk efisiensi ruang kerja
const hideFooter = computed(() => {
  return ['workspace', 'workspace-detail', 'admin'].includes(route.name)
})

// Workspace memakai TopBar editor sendiri (tanpa Navbar global)
const hideNavbar = computed(() => {
  return ['workspace', 'workspace-detail'].includes(route.name)
})
</script>

<template>
  <div class="min-h-screen bg-well flex flex-col font-sans text-ink">
    <Navbar v-if="!hideNavbar" />
    
    <!-- Global Toast Container -->
    <div
      class="fixed right-5 z-[9999] flex flex-col gap-2.5 max-w-md pointer-events-none"
      :class="hideNavbar ? 'top-[68px]' : 'top-5'"
    >
      <div
        v-for="toast in toastState.items"
        :key="toast.id"
        class="pointer-events-auto px-4 py-3 rounded-sm text-sm border flex items-start justify-between gap-4 bg-bay shadow-none"
        :class="{
          'border-signal text-ink': toast.type === 'error',
          'border-moss text-ink': toast.type === 'success',
          'border-edge text-ink': toast.type === 'info',
        }"
      >
        <span class="break-words leading-relaxed">{{ toast.message }}</span>
        <button
          @click="removeToast(toast.id)"
          type="button"
          aria-label="Tutup notifikasi"
          class="text-mist hover:text-ink text-sm font-mono ml-2 h-[24px] w-[24px] flex items-center justify-center cursor-pointer"
        >
          ✕
        </button>
      </div>
    </div>

    <main class="flex-grow flex flex-col relative bg-well">
      <router-view />
    </main>

    <Footer v-if="!hideFooter" />

    <SettingsModal />
    <TrialOfferModal />
  </div>
</template>
