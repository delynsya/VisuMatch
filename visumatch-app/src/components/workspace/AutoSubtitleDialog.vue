<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Captions, LoaderCircle, Trash2, WandSparkles, X } from 'lucide-vue-next'
import { api } from '../../api'

const props = defineProps({
  open: { type: Boolean, default: false },
  projectId: { type: [String, Number], default: null },
  songDuration: { type: Number, default: 0 },
  // Used parts of the song (source/timeline windows). When provided the backend
  // returns review cues already filtered to these windows in TIMELINE time.
  audioWindows: { type: Array, default: () => [] },
})

const emit = defineEmits(['close', 'apply'])

const AUDIO_OPTIONS = [
  { value: 'auto', label: 'Otomatis (deteksi Whisper)' },
  { value: 'id', label: 'Indonesia' },
  { value: 'en', label: 'Inggris' },
  { value: 'other', label: 'Lainnya…' },
]
const SUBTITLE_OPTIONS = [
  { value: 'none', label: 'Sama dengan audio' },
  { value: 'id', label: 'Indonesia' },
  { value: 'en', label: 'Inggris' },
  { value: 'other', label: 'Lainnya…' },
]

const audioLanguage = ref('id')
const audioCustom = ref('')
const subtitleLanguage = ref('none')
const subtitleCustom = ref('')

const status = ref('idle') // idle | running | review | failed | cancelled
const progress = ref(0)
const stage = ref('')
const errorText = ref('')
const jobId = ref(null)
const queueInfo = ref(null)
const result = ref(null)
const lines = ref([])
const droppedLines = ref([])
const showRaw = ref(false)
const showDropped = ref(false)
const shiftSeconds = ref(0)

let pollTimer = null
let requestToken = 0

const isRunning = computed(() => status.value === 'running')
const isAutoLanguage = computed(() => audioLanguage.value === 'auto')
const sourceLabel = computed(() => {
  if (!result.value) return ''
  if (result.value.source === 'gemini') {
    return result.value.translated
      ? 'Transkripsi: Whisper, perapian: Gemini (diterjemahkan)'
      : 'Transkripsi: Whisper, perapian: Gemini'
  }
  return 'Transkripsi: Whisper, tanpa Gemini (mode cadangan)'
})
const detectedLanguage = computed(() => result.value?.language || '')
const languageProbability = computed(() => {
  const p = result.value?.language_probability
  return typeof p === 'number' ? Math.round(p * 100) : null
})
const lowConfidenceCount = computed(() => lines.value.filter((line) => line.lowConfidence).length)
const rawText = computed(() => {
  const segs = result.value?.raw_segments
  if (Array.isArray(segs) && segs.length) return segs.map((seg) => seg.text).join(' ')
  return ''
})
const hasRaw = computed(() => rawText.value.length > 0)

const fallbackCategoryLabel = computed(() => {
  const labels = {
    quota: 'Kuota Gemini',
    network: 'Jaringan ke Gemini',
    slow_response: 'Gemini lambat merespons',
    api_error: 'Error layanan Gemini',
    model_not_found: 'Model Gemini tidak ditemukan',
    invalid_key: 'API key Gemini tidak valid',
  }
  const category = result.value?.fallback_category
  return category ? labels[category] || category : ''
})

const droppedReasonLabel = (reason) => {
  const labels = {
    cta_non_speech: 'Frasa penutup/ajakan di bagian tanpa vokal',
    single_word_cta: 'Ajakan singkat di bagian tanpa vokal',
    junk: 'Bukan teks/lirik (kebisingan)',
    repeat_loop: 'Pengulangan Whisper berturut-turut',
  }
  return labels[reason] || 'Terdeteksi halusinasi'
}

const reset = () => {
  stopPolling()
  status.value = 'idle'
  progress.value = 0
  stage.value = ''
  errorText.value = ''
  jobId.value = null
  queueInfo.value = null
  result.value = null
  lines.value = []
  droppedLines.value = []
  showRaw.value = false
  showDropped.value = false
  shiftSeconds.value = 0
}

const resolveAudioLanguage = () =>
  audioLanguage.value === 'other' ? audioCustom.value.trim() : audioLanguage.value
const resolveSubtitleLanguage = () => {
  if (subtitleLanguage.value === 'none') return null
  return subtitleLanguage.value === 'other' ? subtitleCustom.value.trim() : subtitleLanguage.value
}

const stopPolling = () => {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

const applyResult = (job) => {
  result.value = job.result
  lines.value = (job.result?.cues || []).map((cue, index) => ({
    key: `${index}-${cue.start}`,
    start: cue.start,
    end: cue.end,
    text: cue.text,
    type: cue.type || 'lyric',
    lowConfidence: cue.lowConfidence === true,
    repeated: cue.repeated === true,
  }))
  droppedLines.value = (job.result?.dropped_cues || []).map((cue, index) => ({
    key: `d-${index}-${cue.start}`,
    start: cue.start,
    end: cue.end,
    text: cue.text,
    reason: cue.reason || 'junk',
  }))
  status.value = 'review'
  progress.value = 100
  stage.value = 'Selesai'
}

const restoreDropped = (index) => {
  const item = droppedLines.value[index]
  if (!item) return
  droppedLines.value = droppedLines.value.filter((_, i) => i !== index)
  lines.value = [
    ...lines.value,
    {
      key: `restored-${Date.now()}-${item.start}`,
      start: item.start,
      end: item.end,
      text: item.text,
      type: 'lyric',
      lowConfidence: false,
      repeated: false,
    },
  ].sort((a, b) => a.start - b.start)
}

const restoreAllDropped = () => {
  for (let index = droppedLines.value.length - 1; index >= 0; index -= 1) {
    restoreDropped(index)
  }
}

const poll = async () => {
  if (!props.projectId || !jobId.value) return
  const token = requestToken
  try {
    const job = await api.getAutoSubtitleJob(props.projectId, jobId.value)
    if (token !== requestToken) return
    progress.value = job.progress ?? 0
    stage.value = job.stage || ''
    queueInfo.value = job.queue || null
    if (job.status === 'done' && job.result) {
      stopPolling()
      applyResult(job)
    } else if (job.status === 'failed') {
      stopPolling()
      status.value = 'failed'
      errorText.value = job.error || 'Gagal membuat subtitle.'
    } else if (job.status === 'cancelled') {
      stopPolling()
      status.value = 'cancelled'
      stage.value = 'Dibatalkan'
    }
  } catch (err) {
    if (token !== requestToken) return
    stopPolling()
    status.value = 'failed'
    errorText.value = err?.message || 'Gagal memuat status subtitle.'
  }
}

const start = async () => {
  if (!props.projectId || isRunning.value) return
  reset()
  status.value = 'running'
  stage.value = 'Menunggu antrean'
  progress.value = 5
  const token = ++requestToken
  try {
    const res = await api.startAutoSubtitle(props.projectId, {
      audioLanguage: resolveAudioLanguage() || 'auto',
      subtitleLanguage: resolveSubtitleLanguage(),
      audioWindows: props.audioWindows?.length ? props.audioWindows : undefined,
    })
    if (token !== requestToken) return
    jobId.value = res.job_id
    stopPolling()
    pollTimer = setInterval(poll, 1200)
    void poll()
  } catch (err) {
    if (token !== requestToken) return
    status.value = 'failed'
    errorText.value = err?.message || 'Gagal memulai auto subtitle.'
  }
}

const cancel = async () => {
  if (jobId.value && props.projectId) {
    try {
      await api.cancelAutoSubtitleJob(props.projectId, jobId.value)
    } catch {
      // ignore; polling will reflect the final state
    }
  }
  stopPolling()
  requestToken += 1
  status.value = 'cancelled'
  stage.value = 'Dibatalkan'
}

const removeLine = (index) => {
  lines.value = lines.value.filter((_, i) => i !== index)
}

const applyToTimeline = () => {
  const cues = lines.value
    .filter((line) => String(line.text || '').trim())
    .map((line) => {
      const start = Math.max(0, Number(line.start) || 0)
      let end = Math.max(0, Number(line.end) || 0)
      if (end <= start) end = start + 1
      return { start, end, text: String(line.text).trim(), type: line.type || 'lyric' }
    })
    .filter((line) => line.end > line.start)
    .sort((a, b) => a.start - b.start)
  if (cues.length === 0) return
  emit('apply', {
    cues,
    shiftSeconds: Number(shiftSeconds.value) || 0,
    source: result.value?.source,
    fallbackReason: result.value?.fallback_reason,
    // Cue times are already timeline time when the backend mapped them through
    // the used audio windows; the parent must then skip source->timeline mapping.
    timelineMapped: result.value?.timeline_mapped === true,
    // Windows used for the mapping and the distinct source cues (source time),
    // so the parent can store a re-alignable subtitle session.
    audioWindows: result.value?.audio_windows || [],
    sourceCues: result.value?.source_cues || [],
  })
  emit('close')
}

const formatTime = (value) => {
  const v = Math.max(0, Number(value) || 0)
  const m = Math.floor(v / 60)
  const s = Math.floor(v % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) reset()
    else {
      stopPolling()
      requestToken += 1
    }
  },
)

onBeforeUnmount(() => {
  stopPolling()
  requestToken += 1
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auto-subtitle-title"
      @click.self="emit('close')"
    >
      <div class="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-panel border border-edge bg-panel shadow-2xl">
        <header class="flex shrink-0 items-start justify-between gap-3 border-b border-edge px-4 py-3">
          <div class="flex min-w-0 items-start gap-2.5">
            <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-card border border-edge bg-raise">
              <Captions class="h-4 w-4 text-brand" />
            </div>
            <div class="min-w-0">
              <h2 id="auto-subtitle-title" class="text-base font-semibold text-ink">Auto subtitle</h2>
              <p class="text-[11px] leading-relaxed text-mist">
                Teks subtitle hanya berasal dari transkripsi Whisper; Gemini hanya merapikan.
              </p>
            </div>
          </div>
          <button
            type="button"
            class="flex h-8 w-8 shrink-0 items-center justify-center rounded-chip border border-edge bg-raise text-mist transition-colors hover:bg-edge hover:text-ink"
            aria-label="Tutup"
            @click="emit('close')"
          >
            <X class="h-4 w-4" />
          </button>
        </header>

        <div class="space-y-4 overflow-y-auto p-4 ws-scroll">
          <template v-if="status === 'idle' || status === 'failed' || status === 'cancelled'">
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label class="block">
                <span class="mb-1.5 block text-[11px] text-mist">Bahasa audio</span>
                <select
                  v-model="audioLanguage"
                  class="h-10 w-full rounded-chip border border-edge bg-raise px-3 text-sm text-ink outline-none focus:border-brand"
                >
                  <option v-for="opt in AUDIO_OPTIONS" :key="opt.value" :value="opt.value">
                    {{ opt.label }}
                  </option>
                </select>
                <input
                  v-if="audioLanguage === 'other'"
                  v-model="audioCustom"
                  type="text"
                  placeholder="Kode bahasa, mis. jv, es, ja"
                  class="mt-1.5 h-9 w-full rounded-chip border border-edge bg-raise px-3 text-xs text-ink outline-none focus:border-brand"
                />
              </label>
              <label class="block">
                <span class="mb-1.5 block text-[11px] text-mist">Bahasa subtitle (opsional)</span>
                <select
                  v-model="subtitleLanguage"
                  class="h-10 w-full rounded-chip border border-edge bg-raise px-3 text-sm text-ink outline-none focus:border-brand"
                >
                  <option v-for="opt in SUBTITLE_OPTIONS" :key="opt.value" :value="opt.value">
                    {{ opt.label }}
                  </option>
                </select>
                <input
                  v-if="subtitleLanguage === 'other'"
                  v-model="subtitleCustom"
                  type="text"
                  placeholder="Kode bahasa terjemahan"
                  class="mt-1.5 h-9 w-full rounded-chip border border-edge bg-raise px-3 text-xs text-ink outline-none focus:border-brand"
                />
              </label>
            </div>

            <p class="rounded-card border border-edge bg-raise/50 p-3 text-[11px] leading-relaxed text-mist">
              Untuk lagu berbahasa Indonesia, pilih "Indonesia" — deteksi otomatis sering keliru
              sehingga lirik melenceng. Jeda tanpa vokal lebih dari 3 detik ditandai "♪ Instrumen ♪".
            </p>

            <div
              v-if="isAutoLanguage"
              class="rounded-card border border-ochre/50 bg-ochre/10 p-3 text-[11px] leading-relaxed text-ochre"
            >
              <strong>Peringatan:</strong> mode Otomatis memakai deteksi bahasa Whisper yang bisa salah
              pada lagu. Setelah selesai, periksa "Bahasa terdeteksi" beserta probabilitasnya sebelum
              menerapkan.
            </div>

            <div v-if="errorText" class="rounded-card border border-signal/60 bg-signal/10 p-3 text-sm text-ink">
              {{ errorText }}
            </div>
          </template>

          <template v-else-if="status === 'running'">
            <div class="flex items-center gap-3 rounded-card border border-brand/40 bg-brand/10 p-3">
              <LoaderCircle class="h-4 w-4 shrink-0 animate-spin text-brand" />
              <div class="min-w-0 flex-1">
                <p class="text-sm font-medium text-ink">{{ stage || 'Memproses…' }}</p>
                <p
                  v-if="queueInfo && queueInfo.state !== 'not_found'"
                  class="mt-0.5 text-[11px] text-mist"
                >
                  <template v-if="queueInfo.state === 'queued'">
                    Posisi antrean {{ queueInfo.position }} dari {{ queueInfo.queue_length }}
                    <span v-if="queueInfo.estimated_wait_seconds">
                      · perkiraan {{ queueInfo.estimated_wait_seconds }} dtk
                    </span>
                  </template>
                  <template v-else>Sedang diproses di antrean pekerjaan berat.</template>
                </p>
                <div class="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-deep">
                  <div class="h-full bg-brand transition-all" :style="{ width: `${progress}%` }"></div>
                </div>
              </div>
              <span class="font-mono text-[11px] text-mist">{{ progress }}%</span>
            </div>
            <button
              type="button"
              class="h-9 rounded-chip border border-edge bg-raise px-4 text-sm text-ink transition-colors hover:bg-edge"
              @click="cancel"
            >
              Batalkan
            </button>
          </template>

          <template v-else-if="status === 'review'">
            <div class="space-y-1.5">
              <p class="text-[11px] font-medium text-ink">{{ sourceLabel }}</p>
              <p class="text-[11px] text-mist">
                Bahasa terdeteksi:
                <span class="font-mono text-ink">{{ detectedLanguage || '—' }}</span>
                <template v-if="languageProbability !== null"> · keyakinan {{ languageProbability }}%</template>
              </p>
              <p v-if="lowConfidenceCount > 0" class="text-[11px] text-ochre">
                {{ lowConfidenceCount }} baris ditandai ragu (kepercayaan Whisper rendah) — tinjau baris berwarna.
              </p>
              <p
                v-if="result?.fallback_reason"
                class="rounded-chip border border-ochre/40 bg-ochre/10 px-2 py-1 text-[10px] leading-relaxed text-ochre"
              >
                <span v-if="fallbackCategoryLabel" class="font-semibold">[{{ fallbackCategoryLabel }}]</span>
                Alasan mode cadangan: {{ result.fallback_reason }}
              </p>
              <p
                v-if="result?.timeline_mapped"
                class="rounded-chip border border-brand/40 bg-brand/10 px-2 py-1 text-[10px] leading-relaxed text-brand"
              >
                Waktu di bawah sudah dalam waktu timeline; hanya bagian lagu yang masih dipakai yang ditampilkan.
              </p>
            </div>

            <div
              v-if="droppedLines.length > 0"
              class="rounded-card border border-ochre/40 bg-ochre/10 p-2 text-[11px] leading-relaxed text-ochre"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="font-semibold">
                  {{ droppedLines.length }} baris dibuang sebagai halusinasi
                </span>
                <button
                  type="button"
                  class="rounded-chip border border-ochre/50 bg-ochre/15 px-2 py-0.5 text-[10px] font-medium text-ochre transition-colors hover:bg-ochre/25"
                  @click="showDropped = !showDropped"
                >
                  {{ showDropped ? 'Sembunyikan' : 'Tinjau' }}
                </button>
              </div>
              <p class="mt-1 text-[10px] text-ochre/90">
                Dibuang hanya bila bagian itu terdeteksi bukan ucapan. Pulihkan bila ternyata lirik sah.
              </p>
              <div v-if="showDropped" class="mt-2 space-y-1">
                <div
                  v-for="(item, index) in droppedLines"
                  :key="item.key"
                  class="flex items-center gap-2 rounded-chip border border-ochre/30 bg-panel/60 px-2 py-1"
                >
                  <span class="shrink-0 font-mono text-[10px] text-mist">{{ formatTime(item.start) }}</span>
                  <span class="min-w-0 flex-1 truncate text-[11px] text-ink">{{ item.text }}</span>
                  <span class="shrink-0 text-[9px] text-ochre/90">{{ droppedReasonLabel(item.reason) }}</span>
                  <button
                    type="button"
                    class="shrink-0 rounded-chip border border-brand/40 bg-brand/15 px-2 py-0.5 text-[10px] font-medium text-brand transition-colors hover:bg-brand/25"
                    @click="restoreDropped(index)"
                  >
                    Pulihkan
                  </button>
                </div>
                <button
                  type="button"
                  class="mt-1 rounded-chip border border-ochre/50 bg-ochre/15 px-2 py-1 text-[10px] font-medium text-ochre transition-colors hover:bg-ochre/25"
                  @click="restoreAllDropped"
                >
                  Pulihkan semua
                </button>
              </div>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="text-[11px] text-mist">{{ lines.length }} baris · tinjau sebelum diterapkan</span>
              <div class="flex items-center gap-1 rounded-chip border border-edge bg-raise p-0.5">
                <button
                  type="button"
                  class="rounded px-2 py-1 text-[10px] transition-colors"
                  :class="!showRaw ? 'bg-brand text-deep font-semibold' : 'text-mist hover:text-ink'"
                  @click="showRaw = false"
                >
                  Hasil akhir
                </button>
                <button
                  type="button"
                  class="rounded px-2 py-1 text-[10px] transition-colors disabled:opacity-40"
                  :class="showRaw ? 'bg-brand text-deep font-semibold' : 'text-mist hover:text-ink'"
                  :disabled="!hasRaw"
                  @click="showRaw = true"
                >
                  Teks mentah Whisper
                </button>
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-2 rounded-card border border-edge bg-raise/50 p-2">
              <label class="flex items-center gap-1.5 text-[11px] text-mist">
                Geser semua subtitle
                <input
                  v-model.number="shiftSeconds"
                  type="number"
                  step="0.1"
                  class="h-7 w-20 rounded-chip border border-edge bg-panel px-2 text-xs text-ink outline-none focus:border-brand"
                />
                detik
              </label>
              <span class="text-[10px] text-mist">
                (− lebih awal, + lebih lambat) untuk koreksi offset tetap.
              </span>
            </div>

            <div v-if="!showRaw" class="max-h-[42vh] space-y-1.5 overflow-y-auto ws-scroll pr-1">
              <div
                v-for="(line, index) in lines"
                :key="line.key"
                class="flex items-center gap-2 rounded-chip border px-2 py-1.5"
                :class="line.lowConfidence ? 'border-ochre/60 bg-ochre/10' : 'border-edge bg-raise/60'"
              >
                <input
                  v-model.number="line.start"
                  type="number"
                  step="0.1"
                  min="0"
                  class="h-7 w-16 shrink-0 rounded-chip border border-edge bg-panel px-1 text-right font-mono text-[10px] text-ink outline-none focus:border-brand"
                  title="Awal baris (detik) — ubah untuk menggeser satu baris ini"
                />
                <span class="shrink-0 font-mono text-[10px] text-mist">–{{ formatTime(line.end) }}</span>
                <input
                  v-model="line.text"
                  type="text"
                  class="h-8 min-w-0 flex-1 rounded-chip border border-edge bg-panel px-2 text-xs text-ink outline-none focus:border-brand"
                  :class="{ 'italic text-ochre': line.type === 'instrument' }"
                />
                <span
                  v-if="line.lowConfidence"
                  class="shrink-0 text-[9px] font-semibold uppercase text-ochre"
                  title="Kepercayaan Whisper rendah — periksa teks ini"
                >
                  ragu
                </span>
                <span
                  v-if="line.repeated"
                  class="shrink-0 rounded border border-brand/40 bg-brand/10 px-1 text-[9px] font-semibold uppercase text-brand"
                  title="Baris ini sama dengan baris sebelumnya di lagu (refrain/chorus) — bukan kesalahan"
                >
                  diulang
                </span>
                <button
                  type="button"
                  class="flex h-7 w-7 shrink-0 items-center justify-center rounded text-mist transition-colors hover:bg-signal/20 hover:text-signal"
                  title="Hapus baris"
                  aria-label="Hapus baris"
                  @click="removeLine(index)"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>
              <p v-if="lines.length === 0" class="py-6 text-center text-xs text-mist">
                Tidak ada baris. Coba lagi dengan pengaturan lain.
              </p>
            </div>

            <div v-else class="max-h-[42vh] overflow-y-auto ws-scroll pr-1">
              <pre class="whitespace-pre-wrap rounded-card border border-edge bg-raise/60 p-3 text-[11px] leading-relaxed text-ink">{{ rawText || 'Tidak ada teks mentah.' }}</pre>
              <p class="mt-2 text-[10px] leading-relaxed text-mist">
                Ini keluaran mentah Whisper sebelum dirapikan. Bandingkan dengan "Hasil akhir" untuk
                memastikan perapian tidak mengubah kata.
              </p>
            </div>
          </template>
        </div>

        <footer class="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-edge p-4">
          <button
            type="button"
            class="h-9 rounded-chip border border-edge bg-raise px-4 text-sm font-medium text-ink transition-colors hover:bg-edge"
            @click="emit('close')"
          >
            Tutup
          </button>
          <button
            v-if="status === 'idle' || status === 'failed' || status === 'cancelled'"
            type="button"
            class="flex h-9 items-center gap-2 rounded-chip bg-brand px-4 text-sm font-semibold text-deep transition-colors hover:brightness-110"
            @click="start"
          >
            <WandSparkles class="h-4 w-4" />
            Buat subtitle
          </button>
          <template v-else-if="status === 'review'">
            <button
              type="button"
              class="h-9 rounded-chip border border-edge bg-raise px-4 text-sm font-medium text-ink transition-colors hover:bg-edge"
              @click="start"
            >
              Ulangi
            </button>
            <button
              type="button"
              class="flex h-9 items-center gap-2 rounded-chip bg-brand px-4 text-sm font-semibold text-deep transition-colors hover:brightness-110 disabled:opacity-50"
              :disabled="lines.length === 0"
              @click="applyToTimeline"
            >
              <Captions class="h-4 w-4" />
              Terapkan ke timeline
            </button>
          </template>
        </footer>
      </div>
    </div>
  </Teleport>
</template>
