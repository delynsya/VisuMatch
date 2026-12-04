<script setup>
import { computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import {
  Check,
  Clock3,
  Loader2,
  Sparkles,
  X,
  Zap,
} from 'lucide-vue-next'
import { useTrialOffer } from '../composables/useTrialOffer'

const router = useRouter()
const {
  isOpen,
  isLoading,
  isStarting,
  eligibility,
  errorMessage,
  dismiss,
  start,
} = useTrialOffer()

const isTrialVariant = computed(() => Boolean(eligibility.value?.eligible))
const trialDays = computed(() => Number(eligibility.value?.trial_days) || 7)

const endDateLabel = computed(() => {
  const days = trialDays.value
  const end = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
  try {
    return end.toLocaleDateString('id-ID', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    })
  } catch {
    return `${days} hari dari sekarang`
  }
})

const goToPricing = () => {
  dismiss()
  router.push('/pricing')
}

const handleKeydown = (event) => {
  if (event.key === 'Escape' && isOpen.value) {
    event.preventDefault()
    dismiss()
  }
}

onMounted(() => document.addEventListener('keydown', handleKeydown))
onUnmounted(() => document.removeEventListener('keydown', handleKeydown))
</script>

<template>
  <Teleport to="body">
    <div
      v-if="isOpen"
      class="fixed inset-0 z-[110] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="trial-offer-title"
      @click.self="dismiss"
    >
      <div class="w-full max-w-md overflow-hidden rounded-card border border-edge bg-bay text-ink shadow-2xl">
        <div class="flex items-start justify-between gap-3 border-b border-edge px-5 py-4">
          <div class="flex items-center gap-2.5">
            <span
              class="flex h-9 w-9 items-center justify-center rounded-chip"
              :class="isTrialVariant ? 'bg-ochre/15 text-ochre' : 'bg-brand/15 text-brand'"
            >
              <Sparkles class="h-4 w-4" />
            </span>
            <div>
              <h2 id="trial-offer-title" class="font-barlow text-xl font-semibold text-ink">
                {{ isTrialVariant ? 'Coba Premium gratis' : 'Tingkatkan ke Premium' }}
              </h2>
              <p class="text-xs text-mist">
                {{ isTrialVariant ? `Uji coba ${trialDays} hari, tanpa biaya.` : 'Masa coba sudah pernah dipakai.' }}
              </p>
            </div>
          </div>
          <button
            type="button"
            class="flex h-8 w-8 items-center justify-center rounded-sm text-mist transition-colors hover:bg-well hover:text-ink"
            aria-label="Tutup"
            @click="dismiss"
          >
            <X class="h-4 w-4" />
          </button>
        </div>

        <div class="px-5 py-5">
          <div v-if="isLoading" class="flex items-center gap-2 text-sm text-mist">
            <Loader2 class="h-4 w-4 animate-spin" />
            Memuat status akun...
          </div>

          <template v-else-if="isTrialVariant">
            <div class="flex items-center gap-2 rounded-sm border border-edge bg-well px-3 py-2.5 text-sm">
              <Clock3 class="h-4 w-4 shrink-0 text-ochre" />
              <span class="text-ink">
                Aktif {{ trialDays }} hari, berakhir <span class="font-medium">{{ endDateLabel }}</span>
              </span>
            </div>

            <ul class="mt-4 space-y-2 text-sm text-mist">
              <li class="flex items-start gap-2">
                <Check class="mt-0.5 h-4 w-4 shrink-0 text-moss" />
                Ekspor 1080p tanpa watermark
              </li>
              <li class="flex items-start gap-2">
                <Check class="mt-0.5 h-4 w-4 shrink-0 text-moss" />
                Kuota ekspor dan project lebih besar
              </li>
              <li class="flex items-start gap-2">
                <Check class="mt-0.5 h-4 w-4 shrink-0 text-moss" />
                Tidak ada biaya, tidak perlu kartu
              </li>
            </ul>

            <p class="mt-4 rounded-sm border border-edge bg-well px-3 py-2 text-xs leading-relaxed text-mist">
              Setelah {{ endDateLabel }} akun otomatis kembali ke Free. Uji coba hanya dapat diklaim satu kali per akun.
            </p>

            <p v-if="errorMessage" class="mt-3 text-sm text-signal">{{ errorMessage }}</p>

            <div class="mt-5 flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                class="flex h-[44px] flex-1 items-center justify-center gap-2 rounded-sm border border-brand/50 bg-brand text-sm font-semibold text-deep transition-colors hover:brightness-110 disabled:opacity-50"
                :disabled="isStarting"
                @click="start"
              >
                <Loader2 v-if="isStarting" class="h-4 w-4 animate-spin" />
                <Sparkles v-else class="h-4 w-4" />
                Mulai uji coba
              </button>
              <button
                type="button"
                class="h-[44px] flex-1 rounded-sm border border-edge bg-well text-sm font-medium text-mist transition-colors hover:text-ink"
                @click="dismiss"
              >
                Nanti saja
              </button>
            </div>
          </template>

          <template v-else>
            <p class="text-sm leading-relaxed text-mist">
              Masa coba Premium sudah pernah Anda gunakan. Untuk menikmati 1080p tanpa watermark dan kuota
              lebih besar, lanjutkan dengan berlangganan Premium.
            </p>

            <p v-if="errorMessage" class="mt-3 text-sm text-signal">{{ errorMessage }}</p>

            <div class="mt-5 flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                class="flex h-[44px] flex-1 items-center justify-center gap-2 rounded-sm border border-brand/50 bg-brand text-sm font-semibold text-deep transition-colors hover:brightness-110"
                @click="goToPricing"
              >
                <Zap class="h-4 w-4" />
                Lihat paket Premium
              </button>
              <button
                type="button"
                class="h-[44px] flex-1 rounded-sm border border-edge bg-well text-sm font-medium text-mist transition-colors hover:text-ink"
                @click="dismiss"
              >
                Nanti saja
              </button>
            </div>
          </template>
        </div>
      </div>
    </div>
  </Teleport>
</template>
