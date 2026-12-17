<script setup>
import { computed, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  CheckCircle2,
  CircleAlert,
  Clock3,
  Copy,
  Download,
  FileText,
  Film,
  Loader2,
  Lock,
  RefreshCw,
  Sparkles,
  TriangleAlert,
  X,
} from 'lucide-vue-next'
import { api } from '../../api'
import { showToast } from '../../toast'

const props = defineProps({
  open: { type: Boolean, default: false },
  projectId: { type: [String, Number], default: null },
  projectName: { type: String, default: '' },
  beforeExport: { type: Function, default: null },
})

const emit = defineEmits(['close', 'export-timeline'])

const router = useRouter()

const isLoadingOptions = ref(false)
const options = ref(null)
const resolution = ref('720p')
const fileName = ref('')
const isStarting = ref(false)
const isDownloading = ref(false)
const errorMessage = ref('')
const noticeMessage = ref('')
const job = ref(null)
const history = ref([])
const isLoadingHistory = ref(false)
const credits = ref(null)
const isLoadingCredits = ref(false)
const creditsError = ref('')
const isCopyingCredits = ref(false)
const isDownloadingCredits = ref(false)
let pollTimer = null

const isFreePlan = computed(() => options.value?.plan !== 'premium')
const activeStatus = computed(() => job.value?.status || '')
const isBusy = computed(() => activeStatus.value === 'queued' || activeStatus.value === 'rendering')
const progress = computed(() => {
  const value = Number(job.value?.progress)
  return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0
})
const selectedResolutionInfo = computed(
  () => options.value?.resolutions?.find((item) => item.value === resolution.value) || null,
)
const canSubmit = computed(
  () =>
    Boolean(options.value) &&
    !isStarting.value &&
    !isBusy.value &&
    Boolean(selectedResolutionInfo.value?.allowed) &&
    fileName.value.trim().length > 0,
)

const statusLabel = (status) => {
  if (status === 'queued') return 'Menunggu antrean'
  if (status === 'rendering') return 'Merender'
  if (status === 'done') return 'Selesai'
  if (status === 'failed') return 'Gagal'
  if (status === 'cancelled') return 'Dibatalkan'
  return status || 'Tidak diketahui'
}

const statusClass = (status) => {
  if (status === 'done') return 'border-moss/50 bg-moss/10 text-moss'
  if (status === 'failed') return 'border-signal/50 bg-signal/10 text-signal'
  if (status === 'rendering' || status === 'queued') return 'border-ochre/50 bg-ochre/10 text-ochre'
  if (status === 'cancelled') return 'border-edge bg-well text-mist'
  return 'border-edge bg-well text-mist'
}

const queueText = (queue) => {
  if (!queue || queue.state === 'not_found') return ''
  const eta = Number(queue.estimated_wait_seconds)
  const etaText = Number.isFinite(eta) && eta > 0 ? ` · perkiraan ${eta} dtk` : ''
  if (queue.state === 'queued') {
    return `Posisi antrean: ${queue.position} dari ${queue.queue_length}${etaText}`
  }
  if (queue.state === 'running') {
    return `Sedang diproses${etaText}`
  }
  return ''
}

const formatDate = (value) => {
  if (!value) return '-'
  try {
    return new Date(value).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return '-'
  }
}

const resolutionLabel = (item) => {
  if (!item) return ''
  return `${item.value} · ${item.width}×${item.height}`
}

const stopPolling = () => {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

const loadOptions = async () => {
  if (!props.projectId) return
  isLoadingOptions.value = true
  errorMessage.value = ''
  try {
    const res = await api.getExportOptions(props.projectId)
    options.value = res
    resolution.value = res.default_resolution || (res.plan === 'premium' ? '1080p' : '720p')
    fileName.value = String(res.default_file_name || `${props.projectName || 'visumatch'}-${resolution.value}`)
      .replace(/\.mp4$/i, '')
  } catch (err) {
    errorMessage.value = err?.message || 'Gagal memuat opsi ekspor.'
  } finally {
    isLoadingOptions.value = false
  }
}

const loadHistory = async () => {
  if (!props.projectId) return
  isLoadingHistory.value = true
  try {
    const res = await api.getProjectExports(props.projectId)
    history.value = res.jobs || []
    const active = history.value.find(
      (item) => item.status === 'queued' || item.status === 'rendering',
    )
    if (active && (!job.value || job.value.job_id === active.job_id)) {
      job.value = active
      startPolling(active.job_id)
    }
  } catch {
    // handled by api toast
  } finally {
    isLoadingHistory.value = false
  }
}

const loadCredits = async () => {
  if (!props.projectId) return
  isLoadingCredits.value = true
  creditsError.value = ''
  try {
    credits.value = await api.getExportCredits(props.projectId)
  } catch (err) {
    creditsError.value = err?.message || 'Gagal memuat teks kredit.'
  } finally {
    isLoadingCredits.value = false
  }
}

const copyCredits = async () => {
  const text = credits.value?.text || ''
  if (!text) return
  isCopyingCredits.value = true
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
    } else {
      const area = document.createElement('textarea')
      area.value = text
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      document.execCommand('copy')
      document.body.removeChild(area)
    }
    showToast('Teks kredit disalin', 'success')
  } catch {
    showToast('Gagal menyalin teks kredit', 'error')
  } finally {
    isCopyingCredits.value = false
  }
}

const downloadCredits = async () => {
  if (!props.projectId) return
  isDownloadingCredits.value = true
  creditsError.value = ''
  try {
    const blob = await api.downloadExportCredits(props.projectId)
    const url = window.URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${String(props.projectName || 'visumatch').replace(/[^\w.-]+/g, '-')}-kredit.txt`
    document.body.appendChild(anchor)
    anchor.click()
    window.URL.revokeObjectURL(url)
    document.body.removeChild(anchor)
  } catch (err) {
    creditsError.value = err?.message || 'Gagal mengunduh teks kredit.'
  } finally {
    isDownloadingCredits.value = false
  }
}

const refreshJob = async (jobId) => {
  try {
    const res = await api.getExportJob(jobId)
    job.value = res.job
    if (res.job?.status === 'done' || res.job?.status === 'failed' || res.job?.status === 'cancelled') {
      stopPolling()
      loadHistory()
      if (res.job.status === 'done') {
        showToast('Ekspor video selesai', 'success')
      }
    }
  } catch (err) {
    stopPolling()
    errorMessage.value = err?.message || 'Gagal membaca status ekspor.'
  }
}

const startPolling = (jobId) => {
  stopPolling()
  void refreshJob(jobId)
  pollTimer = setInterval(() => {
    void refreshJob(jobId)
  }, 1000)
}

const handleStart = async () => {
  if (!canSubmit.value || !props.projectId) return
  isStarting.value = true
  errorMessage.value = ''
  noticeMessage.value = ''
  job.value = null
  try {
    if (props.beforeExport) {
      await props.beforeExport()
    }
    const res = await api.startExport(props.projectId, {
      resolution: resolution.value,
      file_name: fileName.value.trim(),
      format: 'mp4',
    })
    job.value = res.job
    if (res.notice) {
      noticeMessage.value = res.notice
      showToast(res.notice, 'info')
    }
    startPolling(res.jobId)
    await loadHistory()
  } catch (err) {
    errorMessage.value = err?.message || 'Gagal memulai ekspor.'
  } finally {
    isStarting.value = false
  }
}

const handleDownload = async (target) => {
  if (!target?.job_id) return
  isDownloading.value = true
  errorMessage.value = ''
  try {
    const blob = await api.downloadExport(target.job_id)
    const url = window.URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = target.file_name || `visumatch-export-${target.job_id}.mp4`
    document.body.appendChild(anchor)
    anchor.click()
    window.URL.revokeObjectURL(url)
    document.body.removeChild(anchor)
  } catch (err) {
    errorMessage.value = err?.message || 'Gagal mengunduh file ekspor.'
  } finally {
    isDownloading.value = false
  }
}

const handleCancel = async () => {
  if (!job.value?.job_id) return
  errorMessage.value = ''
  try {
    const res = await api.cancelExport(job.value.job_id)
    if (res?.job) job.value = res.job
    showToast('Ekspor dibatalkan', 'info')
    await loadHistory()
  } catch (err) {
    errorMessage.value = err?.message || 'Gagal membatalkan ekspor.'
  }
}

const handleUpgrade = () => {
  emit('close')
  router.push('/pricing')
}

const handleClose = () => {
  stopPolling()
  emit('close')
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      job.value = null
      errorMessage.value = ''
      noticeMessage.value = ''
      history.value = []
      credits.value = null
      creditsError.value = ''
      void loadOptions()
      void loadHistory()
      void loadCredits()
    } else {
      stopPolling()
    }
  },
)

onUnmounted(stopPolling)
</script>

<template>
  <div
    v-if="open"
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    role="dialog"
    aria-modal="true"
    aria-labelledby="export-dialog-title"
    @click.self="handleClose"
  >
    <div class="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-sm border border-edge bg-bay p-6 text-ink">
      <div class="mb-5 flex items-start justify-between gap-4 border-b border-edge pb-4">
        <div class="flex items-center gap-2.5">
          <span class="flex h-9 w-9 items-center justify-center rounded-chip bg-brand/15 text-brand">
            <Film class="h-4 w-4" />
          </span>
          <div>
            <h2 id="export-dialog-title" class="font-barlow text-xl font-semibold text-ink">Ekspor video</h2>
            <p class="text-xs text-mist">Render MP4 di server memakai FFmpeg.</p>
          </div>
        </div>
        <button
          type="button"
          class="flex h-9 w-9 items-center justify-center rounded-sm text-mist transition-colors hover:bg-well hover:text-ink"
          aria-label="Tutup dialog ekspor"
          @click="handleClose"
        >
          <X class="h-5 w-5" />
        </button>
      </div>

      <div v-if="isLoadingOptions" class="flex items-center gap-2 rounded-sm border border-edge bg-well px-4 py-3 text-sm text-mist">
        <Loader2 class="h-4 w-4 animate-spin" />
        Memuat opsi ekspor...
      </div>

      <div v-else-if="options" class="space-y-5">
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span class="rounded-chip border border-edge bg-well px-2 py-1 font-mono text-mist">
            Plan: <span class="font-semibold text-ink">{{ options.plan }}</span>
          </span>
          <span class="rounded-chip border border-edge bg-well px-2 py-1 font-mono text-mist">
            Rasio proyek: <span class="font-semibold text-ink">{{ options.ratio }}</span>
          </span>
          <span class="rounded-chip border border-edge bg-well px-2 py-1 font-mono text-mist">
            Format: <span class="font-semibold text-ink">MP4</span>
          </span>
          <span
            v-if="options.watermark"
            class="rounded-chip border border-ochre/50 bg-ochre/10 px-2 py-1 text-ochre"
          >
            Watermark VisuMatch aktif
          </span>
        </div>

        <div v-if="options.limits" class="rounded-sm border border-edge bg-well p-3 text-xs text-mist">
          <p class="mb-1.5 font-medium text-ink">Batas server kecil (2 vCPU / 4 GB)</p>
          <div class="flex flex-wrap gap-x-4 gap-y-1 font-mono">
            <span>Durasi maks {{ Math.round(options.limits.max_duration_sec / 60) }} mnt</span>
            <span>Klip maks {{ options.limits.max_clips }}</span>
            <span>Layer maks {{ options.limits.max_layers }}</span>
            <span>Teks maks {{ options.limits.max_text_clips }}</span>
            <span>Resolusi maks {{ options.limits.max_resolution }}</span>
          </div>
          <p class="mt-1.5">
            Proyek ini: {{ Math.ceil(options.project_stats?.duration_sec || 0) }} dtk ·
            {{ options.project_stats?.clip_count || 0 }} klip ·
            {{ options.project_stats?.layer_count || 0 }} layer ·
            {{ options.project_stats?.text_clip_count || 0 }} teks.
          </p>
        </div>

        <div
          v-if="options.warnings?.length"
          class="flex items-start gap-2 rounded-sm border border-signal/50 bg-signal/10 p-3 text-sm text-signal"
        >
          <TriangleAlert class="mt-0.5 h-4 w-4 shrink-0" />
          <div class="min-w-0 space-y-1">
            <p class="font-medium">Proyek melebihi batas ekspor server.</p>
            <p v-for="warning in options.warnings" :key="warning" class="text-xs">{{ warning }}</p>
          </div>
        </div>

        <div v-if="isFreePlan" class="rounded-sm border border-ochre/40 bg-ochre/10 p-3 text-sm">
          <div class="flex items-start gap-2">
            <Lock class="mt-0.5 h-4 w-4 shrink-0 text-ochre" />
            <div class="min-w-0">
              <p class="font-medium text-ink">Akun free: 720p + watermark.</p>
              <p class="mt-1 text-xs text-mist">
                Upgrade ke Premium untuk membuka 1080p tanpa watermark melalui pembayaran.
              </p>
              <button
                type="button"
                class="mt-3 inline-flex h-9 items-center gap-1.5 rounded-chip border border-brand/50 bg-brand px-3 text-xs font-semibold text-deep transition-colors hover:brightness-110"
                @click="handleUpgrade"
              >
                <Sparkles class="h-3.5 w-3.5" />
                Upgrade ke Premium
              </button>
            </div>
          </div>
        </div>

        <div>
          <span class="mb-2 block text-sm font-medium text-mist">Resolusi</span>
          <div class="grid grid-cols-2 gap-3">
            <button
              v-for="item in options.resolutions"
              :key="item.value"
              type="button"
              class="rounded-sm border p-3 text-left transition-colors"
              :class="
                resolution === item.value
                  ? 'border-teal-tape bg-well text-ink ring-1 ring-teal-tape'
                  : 'border-edge bg-bay text-mist hover:text-ink'
              "
              :disabled="!item.allowed"
              @click="item.allowed && (resolution = item.value)"
            >
              <span class="flex items-center justify-between gap-2">
                <span class="font-barlow text-base font-bold">{{ item.value }}</span>
                <Lock v-if="!item.allowed" class="h-3.5 w-3.5 text-ochre" />
              </span>
              <span class="mt-1 block font-mono text-xs tabular-nums opacity-80">{{ resolutionLabel(item) }}</span>
              <span v-if="!item.allowed" class="mt-1 block text-[11px] text-ochre">Khusus Premium</span>
            </button>
          </div>
        </div>

        <div>
          <label for="export-file-name" class="mb-2 block text-sm font-medium text-mist">Nama file</label>
          <div class="flex items-center gap-2">
            <input
              id="export-file-name"
              v-model="fileName"
              type="text"
              maxlength="120"
              class="h-[44px] min-w-0 flex-1 rounded-sm border border-edge bg-well px-3.5 text-base text-ink outline-none focus-visible:border-signal"
              placeholder="nama-video"
            />
            <span class="shrink-0 rounded-sm border border-edge bg-well px-3 py-2.5 font-mono text-xs text-mist">.mp4</span>
          </div>
        </div>

        <div v-if="noticeMessage" class="flex items-start gap-2 rounded-sm border border-ochre/50 bg-ochre/10 p-3 text-sm text-ochre">
          <CircleAlert class="mt-0.5 h-4 w-4 shrink-0" />
          <span class="min-w-0 break-words">{{ noticeMessage }}</span>
        </div>

        <div v-if="errorMessage" class="flex items-start gap-2 rounded-sm border border-signal/50 bg-signal/10 p-3 text-sm text-signal">
          <CircleAlert class="mt-0.5 h-4 w-4 shrink-0" />
          <span class="min-w-0 break-words">{{ errorMessage }}</span>
        </div>

        <div v-if="job" class="space-y-2 rounded-sm border border-edge bg-well p-3">
          <div class="flex items-center justify-between gap-3 text-xs">
            <span class="font-medium text-ink">Job #{{ job.job_id }} · {{ statusLabel(job.status) }}</span>
            <span class="font-mono tabular-nums text-mist">{{ Math.round(progress) }}%</span>
          </div>
          <div class="h-2 overflow-hidden rounded-full bg-deep">
            <div
              class="h-full rounded-full transition-all"
              :class="job.status === 'failed' ? 'bg-signal' : job.status === 'done' ? 'bg-moss' : 'bg-brand'"
              :style="{ width: `${progress}%` }"
            ></div>
          </div>
          <p v-if="job.status === 'queued'" class="text-xs text-mist">
            Menunggu antrean render. {{ queueText(job.queue) || 'Jangan tutup server.' }}
          </p>
          <p v-else-if="job.status === 'rendering'" class="text-xs text-mist">
            Merender video di server... {{ queueText(job.queue) }} Progres diperbarui otomatis.
          </p>
          <p v-else-if="job.status === 'done'" class="flex items-center gap-1.5 text-xs text-moss">
            <CheckCircle2 class="h-3.5 w-3.5" />
            Ekspor selesai. File siap diunduh.
          </p>
          <p v-else-if="job.status === 'failed'" class="break-words text-xs text-signal">
            {{ job.error_message || 'Ekspor gagal. Coba lagi atau hubungi admin.' }}
          </p>
          <p v-else-if="job.status === 'cancelled'" class="text-xs text-mist">
            Ekspor dibatalkan. File sementara sudah dibersihkan.
          </p>
          <button
            v-if="isBusy"
            type="button"
            class="inline-flex h-8 items-center gap-1.5 rounded-chip border border-signal/50 bg-signal/10 px-2.5 text-[11px] font-medium text-signal transition-colors hover:bg-signal/20"
            @click="handleCancel"
          >
            Batalkan ekspor
          </button>
          <button
            v-if="job.status === 'done' && job.download_available"
            type="button"
            class="inline-flex h-9 items-center gap-1.5 rounded-chip border border-edge bg-raise px-3 text-xs font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
            :disabled="isDownloading"
            @click="handleDownload(job)"
          >
            <Download class="h-3.5 w-3.5" />
            {{ isDownloading ? 'Mengunduh...' : 'Download MP4' }}
          </button>
        </div>

        <div class="flex flex-wrap items-center gap-3 border-t border-edge pt-4">
          <button
            type="button"
            class="inline-flex h-[44px] items-center gap-2 rounded-sm border border-brand/50 bg-brand px-5 text-base font-semibold text-deep transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            :disabled="!canSubmit"
            @click="handleStart"
          >
            <Loader2 v-if="isStarting || isBusy" class="h-4 w-4 animate-spin" />
            <Download v-else class="h-4 w-4" />
            {{ isBusy ? 'Sedang mengekspor...' : isStarting ? 'Memulai...' : 'Mulai ekspor' }}
          </button>
          <button
            type="button"
            class="h-[44px] rounded-sm border border-edge bg-well px-4 text-sm text-mist transition-colors hover:text-ink"
            @click="handleClose"
          >
            Tutup
          </button>
          <span class="ml-auto flex items-center gap-2 text-xs text-mist">
            <span>Ekspor timeline:</span>
            <button type="button" class="font-medium text-brand underline hover:brightness-125" @click="emit('export-timeline', 'xml')">XML</button>
            <button type="button" class="font-medium text-brand underline hover:brightness-125" @click="emit('export-timeline', 'edl')">EDL</button>
          </span>
        </div>

        <div class="border-t border-edge pt-4">
          <div class="mb-2 flex items-center justify-between gap-2">
            <h3 class="flex items-center gap-1.5 text-sm font-semibold text-ink">
              <FileText class="h-4 w-4 text-mist" />
              Kredit &amp; atribusi
            </h3>
            <span
              v-if="credits?.warnings?.count"
              class="rounded-chip border border-edge bg-well px-2 py-0.5 font-mono text-[10px] text-mist"
            >
              {{ credits.warnings.count }} klip
            </span>
          </div>

          <p v-if="isLoadingCredits" class="text-xs text-mist">Memuat teks kredit...</p>
          <p v-else-if="creditsError" class="text-xs text-signal">{{ creditsError }}</p>

          <template v-else-if="credits">
            <div
              v-if="credits.warnings?.share_alike"
              class="mb-2 flex items-start gap-2 rounded-sm border border-signal/50 bg-signal/10 p-3 text-xs text-signal"
            >
              <TriangleAlert class="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Video memuat klip berlisensi CC BY-SA. Aturan "share alike" dapat memengaruhi
                lisensi hasil karya turunan Anda.
              </span>
            </div>
            <div
              v-else-if="credits.warnings?.attribution_required"
              class="mb-2 flex items-start gap-2 rounded-sm border border-ochre/50 bg-ochre/10 p-3 text-xs text-ochre"
            >
              <TriangleAlert class="mt-0.5 h-4 w-4 shrink-0" />
              <span>Beberapa klip wajib atribusi. Sertakan teks kredit saat memublikasikan video.</span>
            </div>

            <div class="rounded-sm border border-edge bg-well p-3">
              <ul v-if="credits.items?.length" class="space-y-2 text-xs">
                <li
                  v-for="item in credits.items"
                  :key="item.b_roll_id"
                  class="border-b border-edge/60 pb-2 last:border-b-0 last:pb-0"
                >
                  <p class="font-medium text-ink">{{ item.title }}</p>
                  <p class="text-mist">Pembuat: <span class="text-ink">{{ item.creator }}</span></p>
                  <p class="text-mist">
                    Lisensi:
                    <a
                      v-if="item.license_url"
                      :href="item.license_url"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="font-medium text-brand underline hover:brightness-125"
                    >{{ item.license_name }}</a>
                    <span v-else class="text-ink">{{ item.license_name }}</span>
                  </p>
                  <p class="text-mist">
                    Sumber:
                    <a
                      v-if="item.source_page_url"
                      :href="item.source_page_url"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="font-medium text-brand underline hover:brightness-125"
                    >{{ item.provider }}</a>
                    <span v-else class="text-ink">{{ item.provider }}</span>
                  </p>
                </li>
              </ul>
              <p v-else class="text-xs text-mist">
                Tidak ada klip yang memerlukan atribusi.
              </p>

              <pre
                v-if="credits.text"
                class="mt-3 max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-chip bg-deep/40 p-2 font-mono text-[10px] leading-relaxed text-mist"
              >{{ credits.text }}</pre>

              <div class="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  class="inline-flex h-8 items-center gap-1.5 rounded-chip border border-edge bg-raise px-2.5 text-[11px] font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
                  :disabled="isCopyingCredits || !credits.text"
                  @click="copyCredits"
                >
                  <Copy class="h-3 w-3" />
                  {{ isCopyingCredits ? 'Menyalin...' : 'Salin kredit' }}
                </button>
                <button
                  type="button"
                  class="inline-flex h-8 items-center gap-1.5 rounded-chip border border-edge bg-raise px-2.5 text-[11px] font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
                  :disabled="isDownloadingCredits"
                  @click="downloadCredits"
                >
                  <Download class="h-3 w-3" />
                  {{ isDownloadingCredits ? 'Mengunduh...' : 'Unduh kredit .txt' }}
                </button>
              </div>

              <p v-if="options?.watermark" class="mt-2 text-[10px] leading-relaxed text-ochre">
                Video ini memakai watermark. Teks kredit tetap ditampilkan dan wajib disertakan.
              </p>
            </div>
          </template>
        </div>

        <div class="border-t border-edge pt-4">
          <div class="mb-2 flex items-center justify-between gap-2">
            <h3 class="flex items-center gap-1.5 text-sm font-semibold text-ink">
              <Clock3 class="h-4 w-4 text-mist" />
              Riwayat ekspor
            </h3>
            <button
              type="button"
              class="flex h-8 w-8 items-center justify-center rounded-chip text-mist transition-colors hover:bg-well hover:text-ink"
              aria-label="Muat ulang riwayat ekspor"
              @click="loadHistory"
            >
              <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': isLoadingHistory }" />
            </button>
          </div>

          <p v-if="isLoadingHistory" class="text-xs text-mist">Memuat riwayat...</p>
          <p v-else-if="history.length === 0" class="rounded-sm border border-edge bg-well px-3 py-2 text-xs text-mist">
            Belum ada ekspor untuk proyek ini.
          </p>
          <ul v-else class="space-y-2">
            <li
              v-for="item in history"
              :key="item.job_id"
              class="flex flex-wrap items-center gap-2 rounded-sm border border-edge bg-well px-3 py-2 text-xs"
            >
              <span class="font-mono text-mist">#{{ item.job_id }}</span>
              <span class="rounded-chip border px-1.5 py-0.5 text-[10px] font-medium" :class="statusClass(item.status)">
                {{ statusLabel(item.status) }}
              </span>
              <span class="font-mono text-mist">{{ item.resolution }}</span>
              <span v-if="item.watermark" class="text-ochre">watermark</span>
              <span class="text-mist">{{ formatDate(item.created_at) }}</span>
              <span class="ml-auto flex items-center gap-2">
                <button
                  v-if="item.download_available"
                  type="button"
                  class="inline-flex h-7 items-center gap-1 rounded-chip border border-edge bg-raise px-2 text-[11px] font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
                  :disabled="isDownloading"
                  @click="handleDownload(item)"
                >
                  <Download class="h-3 w-3" />
                  Unduh
                </button>
                <span v-else-if="item.status === 'done'" class="text-[11px] text-mist">File sudah dibersihkan</span>
                <span v-else-if="item.status === 'failed'" class="max-w-[220px] truncate text-[11px] text-signal" :title="item.error_message">
                  {{ item.error_message || 'Gagal' }}
                </span>
              </span>
            </li>
          </ul>
        </div>
      </div>

      <div v-else-if="errorMessage" class="rounded-sm border border-signal/50 bg-signal/10 p-3 text-sm text-signal">
        {{ errorMessage }}
      </div>
    </div>
  </div>
</template>
