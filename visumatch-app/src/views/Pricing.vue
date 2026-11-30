<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  Check,
  Clock3,
  Loader2,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-vue-next'
import { api } from '../api'
import { showToast } from '../toast'
import { useAuth } from '../stores/auth'

const router = useRouter()
const auth = useAuth()

const plans = ref([])
const trialDays = ref(7)
const limits = ref(null)
const config = ref(null)
const subscription = ref(null)
const isLoading = ref(true)
const errorMessage = ref('')

const selectedMonths = ref(1)
const autoRenew = ref(false)
const isCheckingOut = ref(false)
const isStartingTrial = ref(false)

const pendingOrder = ref(null)
const mockPanelOpen = ref(false)
const snapLoaded = ref(false)
let pollTimer = null

const isLoggedIn = computed(() => auth.isAuthenticated.value)
const isPremium = computed(() => auth.isPremium.value)
const selectedPlan = computed(
  () => plans.value.find((plan) => plan.months === selectedMonths.value) || plans.value[0] || null,
)
const trialAvailable = computed(() => Boolean(subscription.value?.trial_available) && !isPremium.value)

const freeLimits = computed(() => limits.value?.free || { dailyExports: 3, maxProjects: 5 })
const premiumLimits = computed(() => limits.value?.premium || { dailyExports: 30, maxProjects: 50 })

const formatRupiah = (value) => {
  const amount = Number(value) || 0
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0,
  }).format(amount)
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

const stopPolling = () => {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

const loadSubscription = async () => {
  if (!auth.isAuthenticated.value) return
  try {
    subscription.value = await api.getSubscription()
  } catch {
    // opsional
  }
}

const loadAll = async () => {
  isLoading.value = true
  errorMessage.value = ''
  try {
    const res = await api.getBillingPlans()
    plans.value = res.plans || []
    trialDays.value = res.trial_days || 7
    limits.value = res.limits || null
    if (plans.value.length > 0 && !plans.value.some((p) => p.months === selectedMonths.value)) {
      selectedMonths.value = plans.value[0].months
    }
  } catch (err) {
    errorMessage.value = err?.message || 'Gagal memuat daftar paket.'
  }

  if (auth.isAuthenticated.value) {
    try {
      config.value = await api.getBillingConfig()
    } catch {
      // opsional
    }
    await loadSubscription()
  }

  isLoading.value = false
}

const loadSnap = async () => {
  if (snapLoaded.value) return
  if (!config.value?.snap_url || !config.value?.client_key) {
    throw new Error('Konfigurasi pembayaran belum tersedia.')
  }

  await new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-visumatch-snap]')
    if (existing) {
      snapLoaded.value = true
      resolve()
      return
    }
    const script = document.createElement('script')
    script.src = config.value.snap_url
    script.setAttribute('data-client-key', config.value.client_key)
    script.setAttribute('data-visumatch-snap', 'true')
    script.onload = () => {
      snapLoaded.value = true
      resolve()
    }
    script.onerror = () => reject(new Error('Gagal memuat Snap.js'))
    document.body.appendChild(script)
  })
}

const pollStatus = (orderId) => {
  stopPolling()
  let attempts = 0

  const tick = async () => {
    attempts += 1
    try {
      const res = await api.getBillingTransaction(orderId)
      const status = res?.transaction?.status

      if (status === 'paid') {
        stopPolling()
        mockPanelOpen.value = false
        pendingOrder.value = null
        await auth.refreshProfile()
        await loadSubscription()
        showToast('Pembayaran berhasil. Premium aktif.', 'success')
        return
      }

      if (status === 'failed' || status === 'expired' || status === 'cancelled') {
        stopPolling()
        errorMessage.value =
          status === 'expired'
            ? 'Pembayaran kedaluwarsa. Silakan buat transaksi baru.'
            : 'Pembayaran gagal atau dibatalkan.'
        return
      }
    } catch {
      // abaikan, lanjut polling
    }

    if (attempts >= 60) {
      stopPolling()
    }
  }

  void tick()
  pollTimer = setInterval(tick, 2000)
}

const handleCheckout = async () => {
  if (!isLoggedIn.value) {
    router.push({ path: '/login', query: { redirect: '/pricing' } })
    return
  }
  if (!selectedPlan.value) return

  errorMessage.value = ''
  isCheckingOut.value = true

  try {
    const res = await api.checkoutBilling(selectedMonths.value, autoRenew.value)
    pendingOrder.value = { order_id: res.order_id, amount: res.amount, mock: res.mock }

    if (res.mock) {
      mockPanelOpen.value = true
      pollStatus(res.order_id)
      return
    }

    await loadSnap()
    if (!window.snap?.pay) {
      throw new Error('Snap.js tidak tersedia. Periksa koneksi atau konfigurasi pembayaran.')
    }

    window.snap.pay(res.token, {
      onSuccess: () => {
        showToast('Pembayaran diterima. Menunggu konfirmasi server...', 'info')
        pollStatus(res.order_id)
      },
      onPending: () => {
        showToast('Pembayaran menunggu penyelesaian.', 'info')
        pollStatus(res.order_id)
      },
      onError: () => {
        errorMessage.value = 'Pembayaran gagal. Silakan coba lagi.'
        stopPolling()
      },
      onClose: () => {
        if (pendingOrder.value?.order_id === res.order_id) {
          showToast('Jendela pembayaran ditutup. Status transaksi akan dicek.', 'info')
          pollStatus(res.order_id)
        }
      },
    })
  } catch (err) {
    errorMessage.value = err?.message || 'Gagal memulai pembayaran.'
  } finally {
    isCheckingOut.value = false
  }
}

const simulatePayment = async (status) => {
  if (!pendingOrder.value?.order_id) return
  try {
    await api.simulateBilling(pendingOrder.value.order_id, status)
    await pollStatus(pendingOrder.value.order_id)
  } catch (err) {
    errorMessage.value = err?.message || 'Gagal mensimulasikan pembayaran.'
  }
}

const startTrial = async () => {
  if (!isLoggedIn.value) {
    router.push({ path: '/login', query: { redirect: '/pricing' } })
    return
  }
  if (!window.confirm(`Mulai masa coba Premium ${trialDays.value} hari? Masa coba hanya bisa diklaim sekali.`)) {
    return
  }

  isStartingTrial.value = true
  errorMessage.value = ''
  try {
    const res = await api.startPremiumTrial()
    auth.updateUser(res.user)
    await loadSubscription()
    showToast(res.message || 'Masa coba Premium dimulai', 'success')
  } catch (err) {
    errorMessage.value = err?.message || 'Gagal memulai masa coba Premium.'
  } finally {
    isStartingTrial.value = false
  }
}

onMounted(loadAll)
onUnmounted(stopPolling)
</script>

<template>
  <div class="min-h-[calc(100vh-72px)] w-full bg-well text-ink">
    <div class="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6">
      <div class="text-center">
        <span class="inline-flex items-center gap-1.5 rounded-chip border border-edge bg-bay px-2.5 py-1 text-xs text-mist">
          <ShieldCheck class="h-3.5 w-3.5" />
          Pembayaran sandbox Midtrans
        </span>
        <h1 class="mt-4 font-barlow text-3xl font-semibold tracking-tight text-ink sm:text-4xl">
          Pilih paket VisuMatch
        </h1>
        <p class="mx-auto mt-2 max-w-xl text-sm text-mist">
          Free untuk mencoba, Premium untuk ekspor 1080p tanpa watermark dan kuota lebih longgar.
        </p>
        <p v-if="isPremium" class="mt-3 text-sm text-moss">
          Paket Anda saat ini: Premium
          <span v-if="subscription?.plan_expires_at">· berakhir {{ formatDateOnly(subscription.plan_expires_at) }}</span>
        </p>
      </div>

      <div v-if="isLoading" class="mt-10 flex items-center justify-center gap-2 text-sm text-mist">
        <Loader2 class="h-4 w-4 animate-spin" />
        Memuat paket...
      </div>

      <div v-else class="mt-8 grid gap-4 lg:grid-cols-2">
        <!-- FREE -->
        <div class="flex flex-col rounded-sm border border-edge bg-bay p-6">
          <div class="flex items-center justify-between">
            <h2 class="font-barlow text-xl font-semibold text-ink">Free</h2>
            <span class="rounded-chip border border-edge bg-well px-2 py-0.5 text-xs text-mist">Gratis</span>
          </div>
          <p class="mt-1 text-sm text-mist">Cukup untuk mencoba alur ekspor.</p>
          <p class="mt-4 font-barlow text-3xl font-bold text-ink">Rp 0</p>

          <ul class="mt-5 space-y-2 text-sm text-mist">
            <li class="flex items-start gap-2">
              <Check class="mt-0.5 h-4 w-4 shrink-0 text-moss" />
              Ekspor 720p dengan watermark VisuMatch
            </li>
            <li class="flex items-start gap-2">
              <Check class="mt-0.5 h-4 w-4 shrink-0 text-moss" />
              {{ freeLimits.dailyExports }} ekspor per hari
            </li>
            <li class="flex items-start gap-2">
              <Check class="mt-0.5 h-4 w-4 shrink-0 text-moss" />
              Maksimal {{ freeLimits.maxProjects }} project
            </li>
          </ul>

          <div class="mt-auto pt-6">
            <span class="inline-flex h-[44px] items-center rounded-sm border border-edge bg-well px-4 text-sm text-mist">
              Paket saat ini
            </span>
          </div>
        </div>

        <!-- PREMIUM -->
        <div class="flex flex-col rounded-sm border border-brand/60 bg-bay p-6 ring-1 ring-brand/40">
          <div class="flex items-center justify-between">
            <h2 class="flex items-center gap-2 font-barlow text-xl font-semibold text-ink">
              <Sparkles class="h-5 w-5 text-ochre" />
              Premium
            </h2>
            <span class="rounded-chip border border-ochre/50 bg-ochre/10 px-2 py-0.5 text-xs text-ochre">
              Tanpa watermark
            </span>
          </div>
          <p class="mt-1 text-sm text-mist">Untuk hasil final 1080p dan produksi rutin.</p>

          <ul class="mt-5 space-y-2 text-sm text-mist">
            <li class="flex items-start gap-2">
              <Check class="mt-0.5 h-4 w-4 shrink-0 text-moss" />
              Ekspor 1080p tanpa watermark
            </li>
            <li class="flex items-start gap-2">
              <Check class="mt-0.5 h-4 w-4 shrink-0 text-moss" />
              {{ premiumLimits.dailyExports }} ekspor per hari
            </li>
            <li class="flex items-start gap-2">
              <Check class="mt-0.5 h-4 w-4 shrink-0 text-moss" />
              Maksimal {{ premiumLimits.maxProjects }} project
            </li>
          </ul>

          <div class="mt-5">
            <p class="mb-2 text-sm font-medium text-mist">Pilih durasi</p>
            <div class="grid grid-cols-3 gap-2">
              <button
                v-for="plan in plans"
                :key="plan.months"
                type="button"
                class="rounded-sm border px-2 py-2.5 text-center transition-colors"
                :class="
                  selectedMonths === plan.months
                    ? 'border-brand bg-well text-ink ring-1 ring-brand'
                    : 'border-edge bg-bay text-mist hover:text-ink'
                "
                @click="selectedMonths = plan.months"
              >
                <span class="block text-sm font-semibold">{{ plan.label }}</span>
                <span class="mt-0.5 block font-mono text-xs tabular-nums">{{ formatRupiah(plan.amount) }}</span>
              </button>
            </div>
          </div>

          <label class="mt-4 flex items-start gap-2 text-sm text-mist">
            <input v-model="autoRenew" type="checkbox" class="mt-0.5 h-4 w-4 accent-[#3F8A8C]" />
            <span>
              Perpanjangan otomatis
              <span class="block text-xs text-mist/80">
                Sistem membuat invoice pengingat sebelum berakhir. Tidak ada penagihan diam-diam.
              </span>
            </span>
          </label>

          <div v-if="errorMessage" class="mt-4 rounded-sm border border-signal/50 bg-signal/10 px-3 py-2 text-sm text-signal">
            {{ errorMessage }}
          </div>

          <div v-if="pendingOrder && !mockPanelOpen" class="mt-4 rounded-sm border border-ochre/40 bg-ochre/10 px-3 py-2 text-xs text-ochre">
            Menunggu konfirmasi pembayaran untuk order {{ pendingOrder.order_id }}...
          </div>

          <div class="mt-auto space-y-2 pt-6">
            <button
              type="button"
              class="flex h-[44px] w-full items-center justify-center gap-2 rounded-sm border border-brand/50 bg-brand text-sm font-semibold text-deep transition-colors hover:brightness-110 disabled:opacity-50"
              :disabled="isCheckingOut || !selectedPlan"
              @click="handleCheckout"
            >
              <Loader2 v-if="isCheckingOut" class="h-4 w-4 animate-spin" />
              <Sparkles v-else class="h-4 w-4" />
              {{ isPremium ? 'Perpanjang Premium' : 'Upgrade ke Premium' }}
              <span v-if="selectedPlan">· {{ formatRupiah(selectedPlan.amount) }}</span>
            </button>

            <button
              v-if="trialAvailable"
              type="button"
              class="flex h-[44px] w-full items-center justify-center gap-2 rounded-sm border border-edge bg-well text-sm font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
              :disabled="isStartingTrial"
              @click="startTrial"
            >
              <Loader2 v-if="isStartingTrial" class="h-4 w-4 animate-spin" />
              <Clock3 v-else class="h-4 w-4" />
              Coba Premium {{ trialDays }} hari
            </button>

            <p v-if="!isLoggedIn" class="text-center text-xs text-mist">
              Anda akan diarahkan untuk masuk sebelum membayar.
            </p>
          </div>
        </div>
      </div>

      <div class="mt-6 rounded-sm border border-edge bg-bay px-4 py-3 text-xs text-mist">
        Semua pembayaran diproses Midtrans dalam mode sandbox (tidak ada uang asli). Status Premium hanya aktif
        setelah notifikasi pembayaran valid diterima server.
      </div>
    </div>

    <!-- Panel simulasi pembayaran (mode mock) -->
    <div
      v-if="mockPanelOpen"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mock-payment-title"
    >
      <div class="w-full max-w-md rounded-sm border border-edge bg-bay p-6 text-ink">
        <div class="mb-4 flex items-start justify-between gap-3 border-b border-edge pb-4">
          <div>
            <h2 id="mock-payment-title" class="font-barlow text-xl font-semibold text-ink">Simulasi pembayaran</h2>
            <p class="mt-1 text-xs text-mist">
              Mode MIDTRANS_MOCK aktif. Tidak ada transaksi nyata.
            </p>
          </div>
          <button
            type="button"
            class="flex h-8 w-8 items-center justify-center rounded-sm text-mist hover:text-ink"
            aria-label="Tutup simulasi"
            @click="mockPanelOpen = false"
          >
            <X class="h-5 w-5" />
          </button>
        </div>

        <dl class="space-y-2 text-sm">
          <div class="flex items-center justify-between gap-3">
            <dt class="text-mist">Order</dt>
            <dd class="font-mono text-xs text-ink">{{ pendingOrder?.order_id }}</dd>
          </div>
          <div class="flex items-center justify-between gap-3">
            <dt class="text-mist">Jumlah</dt>
            <dd class="text-ink">{{ formatRupiah(pendingOrder?.amount) }}</dd>
          </div>
        </dl>

        <p v-if="errorMessage" class="mt-3 text-sm text-signal">{{ errorMessage }}</p>

        <div class="mt-5 space-y-2">
          <button
            type="button"
            class="flex h-[44px] w-full items-center justify-center gap-2 rounded-sm border border-brand/50 bg-brand text-sm font-semibold text-deep transition-colors hover:brightness-110"
            @click="simulatePayment('settlement')"
          >
            <Check class="h-4 w-4" />
            Simulasikan pembayaran sukses
          </button>
          <button
            type="button"
            class="flex h-[44px] w-full items-center justify-center gap-2 rounded-sm border border-signal/50 bg-signal/10 text-sm font-medium text-signal transition-colors hover:bg-signal/20"
            @click="simulatePayment('deny')"
          >
            <X class="h-4 w-4" />
            Simulasikan pembayaran gagal
          </button>
          <button
            type="button"
            class="flex h-[44px] w-full items-center justify-center gap-2 rounded-sm border border-edge bg-well text-sm font-medium text-mist transition-colors hover:text-ink"
            @click="simulatePayment('expire')"
          >
            <Clock3 class="h-4 w-4" />
            Simulasikan kedaluwarsa
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
