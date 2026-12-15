<script setup>
import { computed, ref } from 'vue'
import {
  LoaderCircle,
  Music,
  RefreshCw,
  WandSparkles,
  X,
} from 'lucide-vue-next'
import { formatBytes } from '../../utils/media'
import { visibleWarnings } from '../../utils/externalText'

const props = defineProps({
  open: { type: Boolean, default: false },
  isGenerating: { type: Boolean, default: false },
  error: { type: String, default: '' },
  warnings: { type: Array, default: () => [] },
  analysis: { type: Object, default: null },
  aspectRatio: { type: String, default: '16:9' },
  duration: { type: Number, default: 30 },
  contextHint: { type: String, default: '' },
  file: { type: File, default: null },
  rangeStart: { type: Number, default: 0 },
  rangeEnd: { type: Number, default: 60 },
  songDuration: { type: Number, default: 60 },
  maxClips: { type: Number, default: 12 },
  minClipDuration: { type: Number, default: 3 },
  maxClipDuration: { type: Number, default: 6 },
  mode: { type: String, default: 'complete' },
  reusableTheme: { type: String, default: '' },
  forceNewTheme: { type: Boolean, default: false },
  conflict: { type: String, default: '' },
  undoToken: { type: String, default: null },
  isUndoing: { type: Boolean, default: false },
  progress: { type: Number, default: 0 },
  stage: { type: String, default: '' },
  hasAudioClips: { type: Boolean, default: false },
  windowCount: { type: Number, default: 0 },
  usedAudioDuration: { type: Number, default: 0 },
  rangeTruncated: { type: Boolean, default: false },
  transcriptionCached: { type: Boolean, default: false },
  estimateSeconds: { type: Number, default: 0 },
  estimateSource: { type: String, default: 'config' },
})

const emit = defineEmits([
  'close',
  'submit',
  'update:aspectRatio',
  'update:duration',
  'update:contextHint',
  'update:rangeStart',
  'update:rangeEnd',
  'update:maxClips',
  'update:minClipDuration',
  'update:maxClipDuration',
  'update:mode',
  'update:forceNewTheme',
  'file-selected',
  'clear-file',
  'generate-next',
  'resolve-conflict',
  'cancel-conflict',
  'undo',
  'move-to-v1',
  'cancel',
])

const fileInput = ref(null)

const safeSongDuration = computed(() =>
  Math.max(1, Number(props.songDuration) || Number(props.duration) || 60),
)

const displayWarnings = computed(() => visibleWarnings(props.warnings))

const windowLength = computed(() =>
  Math.max(0, Number(props.rangeEnd) - Number(props.rangeStart)),
)

const rangeInvalid = computed(
  () =>
    windowLength.value < 2 ||
    Number(props.rangeEnd) > safeSongDuration.value + 0.01 ||
    Number(props.rangeStart) < 0,
)

const nextRange = computed(() => {
  const start = Math.min(Number(props.rangeEnd) || 0, safeSongDuration.value)
  const end = Math.min(start + 60, safeSongDuration.value)
  return { start, end, available: end - start >= 2 }
})

const estimateLabel = computed(() => {
  const seconds = Math.max(0, Number(props.estimateSeconds) || 0)
  if (!seconds) return ''
  const mins = Math.floor(seconds / 60)
  const secs = Math.round(seconds % 60)
  return mins > 0 ? `± ${mins} mnt ${secs} dtk` : `± ${secs} dtk`
})

const showEstimate = computed(
  () =>
    props.hasAudioClips &&
    !props.transcriptionCached &&
    !props.isGenerating &&
    estimateLabel.value.length > 0,
)

const canSubmit = computed(
  () => props.hasAudioClips && !props.isGenerating && !rangeInvalid.value,
)

const formatMmss = (seconds) => {
  const value = Math.max(0, Number(seconds) || 0)
  const mins = Math.floor(value / 60)
  const secs = Math.floor(value % 60)
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

const quickRanges = computed(() => [
  { label: '30 dtk', seconds: 30 },
  { label: '60 dtk', seconds: 60 },
  { label: '90 dtk', seconds: 90 },
])

const applyQuickRange = (seconds) => {
  const start = Math.max(0, Number(props.rangeStart) || 0)
  emit('update:rangeEnd', Math.min(start + seconds, safeSongDuration.value))
}

const applyFullSong = () => {
  emit('update:rangeStart', 0)
  emit('update:rangeEnd', safeSongDuration.value)
}

const pickFile = () => {
  fileInput.value?.click()
}

const onFileChange = (event) => {
  const file = event.target.files?.[0]
  if (file) {
    emit('file-selected', file)
  }
  event.target.value = ''
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="broll-modal-title"
      @click.self="emit('close')"
    >
      <div class="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-panel border border-edge bg-panel shadow-2xl">
        <header class="flex shrink-0 items-start justify-between gap-3 border-b border-edge px-4 py-3">
          <div class="flex min-w-0 items-start gap-2.5">
            <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-card border border-edge bg-raise">
              <WandSparkles class="h-4 w-4 text-brand" />
            </div>
            <div class="min-w-0">
              <h2 id="broll-modal-title" class="text-base font-semibold text-ink">
                Naskah &amp; AI B-roll
              </h2>
              <p class="text-[11px] leading-relaxed text-mist">
                Multimodal audio-context matcher — baca judul, artis, genre, mood,
                tempo, dan transkrip opsional.
              </p>
            </div>
          </div>
          <button
            type="button"
            class="flex h-8 w-8 shrink-0 items-center justify-center rounded-chip border border-edge bg-raise text-mist transition-colors hover:bg-edge hover:text-ink disabled:opacity-50"
            aria-label="Tutup modal"
            :disabled="isGenerating"
            @click="emit('close')"
          >
            <X class="h-4 w-4" />
          </button>
        </header>

        <div class="space-y-4 overflow-y-auto p-4 ws-scroll">
          <input
            ref="fileInput"
            type="file"
            accept=".mp3,.wav,.mp4,.m4a,.mov,.webm,.ogg,audio/*,video/*"
            class="hidden"
            @change="onFileChange"
          />

          <div
            role="button"
            tabindex="0"
            class="flex min-h-[92px] w-full cursor-pointer items-center justify-center gap-3 rounded-card border border-dashed p-4 transition-colors"
            :class="
              file
                ? 'border-brand bg-brand/10'
                : 'border-edge bg-raise/40 hover:border-mist'
            "
            @click="pickFile"
            @keyup.enter="pickFile"
          >
            <template v-if="!file">
              <Music class="h-5 w-5 shrink-0 text-mist" />
              <div class="text-center">
                <p class="text-sm font-medium text-ink">Pilih file lagu / audio / video</p>
                <p class="mt-0.5 text-[11px] text-mist">
                  MP3, WAV, MP4 — metadata ID3 &amp; mood dibaca otomatis
                </p>
              </div>
            </template>
            <template v-else>
              <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-chip border border-edge bg-panel">
                <Music class="h-4 w-4 text-brand" />
              </div>
              <div class="min-w-0 flex-1">
                <p class="truncate text-sm font-medium text-ink">{{ file.name }}</p>
                <p class="font-mono text-[11px] text-mist">{{ formatBytes(file.size) }}</p>
              </div>
              <button
                type="button"
                class="h-7 shrink-0 rounded-chip border border-edge bg-panel px-2 text-[11px] text-mist transition-colors hover:bg-edge hover:text-ink"
                @click.stop="emit('clear-file')"
              >
                Ganti
              </button>
            </template>
          </div>

          <div>
            <label for="broll-context-hint" class="mb-1.5 block text-[11px] text-mist">
              Judul lagu / suasana
              <span class="text-mist/70">(opsional, tapi sangat membantu akurasi tema)</span>
            </label>
            <input
              id="broll-context-hint"
              :value="contextHint"
              type="text"
              :disabled="isGenerating"
              placeholder="Contoh: Tokyo Drift - High Energy"
              class="h-10 w-full rounded-chip border border-edge bg-raise px-3 text-sm text-ink outline-none placeholder:text-mist/50 focus:border-brand disabled:opacity-60"
              @input="emit('update:contextHint', $event.target.value)"
            />
            <p class="mt-1 text-[10px] leading-relaxed text-mist">
              Judul + mood menjadi penentu utama tema. Metadata ID3 dipakai lebih
              dulu bila tersedia; isi manual di sini jika nama file tidak jelas.
            </p>
          </div>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label for="broll-aspect-ratio" class="mb-1.5 block text-[11px] text-mist">
                Aspect ratio
              </label>
              <select
                id="broll-aspect-ratio"
                :value="aspectRatio"
                :disabled="isGenerating"
                class="h-10 w-full rounded-chip border border-edge bg-raise px-3 text-sm text-ink outline-none focus:border-brand disabled:opacity-60"
                @change="emit('update:aspectRatio', $event.target.value)"
              >
                <option value="16:9">16:9 — Landscape</option>
                <option value="9:16">9:16 — Portrait</option>
                <option value="1:1">1:1 — Square</option>
              </select>
            </div>
            <div>
              <span class="mb-1.5 block text-[11px] text-mist">Batas klip</span>
              <div class="grid grid-cols-3 gap-1.5">
                <label class="block">
                  <span class="mb-1 block text-[9px] uppercase tracking-wide text-mist">Maks</span>
                  <input
                    :value="maxClips"
                    type="number"
                    min="1"
                    max="60"
                    step="1"
                    :disabled="isGenerating"
                    class="h-8 w-full rounded-chip border border-edge bg-raise px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand disabled:opacity-60"
                    @input="emit('update:maxClips', Math.max(1, Number($event.target.value) || 1))"
                  />
                </label>
                <label class="block">
                  <span class="mb-1 block text-[9px] uppercase tracking-wide text-mist">Min s</span>
                  <input
                    :value="minClipDuration"
                    type="number"
                    min="1"
                    max="20"
                    step="0.5"
                    :disabled="isGenerating"
                    class="h-8 w-full rounded-chip border border-edge bg-raise px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand disabled:opacity-60"
                    @input="emit('update:minClipDuration', Number($event.target.value) || 1)"
                  />
                </label>
                <label class="block">
                  <span class="mb-1 block text-[9px] uppercase tracking-wide text-mist">Maks s</span>
                  <input
                    :value="maxClipDuration"
                    type="number"
                    min="2"
                    max="30"
                    step="0.5"
                    :disabled="isGenerating"
                    class="h-8 w-full rounded-chip border border-edge bg-raise px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand disabled:opacity-60"
                    @input="emit('update:maxClipDuration', Number($event.target.value) || 2)"
                  />
                </label>
              </div>
            </div>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="mb-2 flex items-center justify-between gap-2">
              <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">
                Tema visual lagu
              </span>
              <span
                class="rounded-chip border px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide"
                :class="
                  reusableTheme
                    ? 'border-moss/50 bg-moss/10 text-moss'
                    : 'border-ochre/50 bg-ochre/10 text-ochre'
                "
              >
                {{ reusableTheme ? 'dipakai ulang' : 'tema baru' }}
              </span>
            </div>
            <p class="break-words text-[11px] leading-relaxed text-ink">
              {{ reusableTheme || 'Belum ada tema untuk susunan audio ini.' }}
            </p>
            <p class="mt-1 text-[10px] leading-relaxed text-mist">
              Tema yang sama dipakai ulang saat generate pada rentang audio yang sama.
              Tema diperbarui otomatis bila audio di-trim/di-split, atau saat Anda memilih
              "Buat tema baru".
            </p>
            <button
              type="button"
              class="mt-2 h-8 rounded-chip border border-edge bg-panel px-2 text-[10px] font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
              :disabled="isGenerating || forceNewTheme"
              @click="emit('update:forceNewTheme', true)"
            >
              {{ forceNewTheme ? 'Tema baru akan dibuat' : 'Buat tema baru' }}
            </button>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <span class="mb-2 block text-[11px] font-semibold uppercase tracking-wide text-mist">
              Mode pemilihan klip
            </span>
            <div class="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                class="rounded-chip border px-2 py-1.5 text-left text-[11px] transition-colors"
                :class="
                  mode === 'complete'
                    ? 'border-brand bg-brand/15 text-ink'
                    : 'border-edge bg-panel text-mist hover:bg-edge'
                "
                :disabled="isGenerating"
                @click="emit('update:mode', 'complete')"
              >
                <span class="block font-semibold">Lengkap</span>
                <span class="block text-[10px] leading-snug text-mist">
                  Semua segmen terisi. Bila tidak ada klip yang cocok, dipakai klip netral
                  bertanda "tema terdekat".
                </span>
              </button>
              <button
                type="button"
                class="rounded-chip border px-2 py-1.5 text-left text-[11px] transition-colors"
                :class="
                  mode === 'precision'
                    ? 'border-brand bg-brand/15 text-ink'
                    : 'border-edge bg-panel text-mist hover:bg-edge'
                "
                :disabled="isGenerating"
                @click="emit('update:mode', 'precision')"
              >
                <span class="block font-semibold">Presisi tinggi</span>
                <span class="block text-[10px] leading-snug text-mist">
                  Hanya klip yang subjek utamanya cocok. Segmen lain dikosongkan agar
                  tidak ada klip yang salah.
                </span>
              </button>
            </div>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3">
            <div class="mb-2 flex items-center justify-between">
              <span class="text-[11px] font-semibold uppercase tracking-wide text-mist">
                Rentang generate (waktu timeline)
              </span>
              <span class="font-mono text-[10px] text-brand">
                {{ formatMmss(windowLength) }} · {{ Math.max(0, Math.round(windowLength / 4.5)) }} klip
              </span>
            </div>

            <div class="grid grid-cols-2 gap-2">
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Mulai (detik)</span>
                <input
                  :value="rangeStart"
                  type="number"
                  min="0"
                  :max="Math.max(0, safeSongDuration - 2)"
                  step="1"
                  :disabled="isGenerating"
                  class="h-9 w-full rounded-chip border border-edge bg-panel px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand disabled:opacity-60"
                  @input="emit('update:rangeStart', Math.max(0, Number($event.target.value) || 0))"
                />
              </label>
              <label class="block">
                <span class="mb-1 block text-[10px] text-mist">Selesai (detik)</span>
                <input
                  :value="rangeEnd"
                  type="number"
                  min="1"
                  :max="safeSongDuration"
                  step="1"
                  :disabled="isGenerating"
                  class="h-9 w-full rounded-chip border border-edge bg-panel px-2 font-mono text-xs tabular-nums text-ink outline-none focus:border-brand disabled:opacity-60"
                  @input="emit('update:rangeEnd', Number($event.target.value) || 0)"
                />
              </label>
            </div>

            <div class="mt-2 flex flex-wrap items-center gap-1.5">
              <button
                v-for="option in quickRanges"
                :key="option.seconds"
                type="button"
                class="h-7 rounded-chip border border-edge bg-panel px-2 text-[10px] font-medium text-mist transition-colors hover:border-brand hover:text-ink disabled:opacity-50"
                :disabled="isGenerating"
                @click="applyQuickRange(option.seconds)"
              >
                {{ option.label }}
              </button>
              <button
                type="button"
                class="h-7 rounded-chip border border-edge bg-panel px-2 text-[10px] font-medium text-mist transition-colors hover:border-brand hover:text-ink disabled:opacity-50"
                :disabled="isGenerating"
                @click="applyFullSong"
              >
                Seluruh audio terpakai
              </button>
              <span class="ml-auto font-mono text-[10px] text-mist">
                audio {{ formatMmss(safeSongDuration) }}
              </span>
            </div>

            <p v-if="rangeInvalid" class="mt-2 text-[10px] text-signal">
              Rentang harus minimal 2 detik dan tidak melebihi durasi lagu.
            </p>

            <p v-if="rangeTruncated" class="mt-2 text-[10px] leading-relaxed text-ochre">
              Rentang dipotong ke 5 menit pertama. Perkecil/geser rentang untuk bagian lagu berikutnya.
            </p>

            <p v-if="!hasAudioClips" class="mt-2 text-[10px] leading-relaxed text-signal">
              Tambahkan klip audio ke timeline terlebih dahulu sebelum generate B-Roll.
            </p>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3 text-[11px] leading-relaxed text-mist">
            <p class="font-medium text-ink">
              {{ windowCount }} jendela audio · {{ formatMmss(usedAudioDuration) }} dipakai
            </p>
            <p class="mt-1">
              Analisis hanya memakai bagian lagu yang masih ada di timeline. Bagian yang dipotong
              tidak ikut, dan klip B-Roll ditaruh sesuai posisi timeline-nya.
            </p>
            <p class="mt-1 text-[10px] text-mist/80">
              Perubahan volume/fade tidak memengaruhi analisis; trim, split, dan posisi klip memengaruhi.
            </p>
            <p v-if="file" class="mt-1 text-[10px] text-ochre">
              File yang dipilih di atas dianalisis penuh; jendela audio timeline diabaikan untuk file ini.
            </p>
            <p v-if="showEstimate" class="mt-1 font-mono text-[10px] text-brand">
              Perkiraan transkripsi: {{ estimateLabel }} (file sumber penuh)
              <span v-if="estimateSource === 'measured'" class="text-mist">· dari job terakhir</span>
            </p>
            <p v-else-if="hasAudioClips && transcriptionCached" class="mt-1 font-mono text-[10px] text-moss">
              Transkripsi file sumber sudah di-cache — tidak ada transkripsi ulang.
            </p>
          </div>

          <div class="rounded-card border border-edge bg-raise/50 p-3 text-[11px] leading-relaxed text-mist">
            AI hanya menganalisis rentang yang dipilih, membuat paling banyak
            {{ maxClips }} klip berdurasi {{ minClipDuration }}–{{ maxClipDuration }} detik,
            lalu menaruhnya di track V1 pada posisi waktu yang sesuai.
          </div>

          <div
            v-if="isGenerating"
            class="space-y-2 rounded-card border border-brand/40 bg-brand/10 p-3"
          >
            <div class="flex items-start gap-3">
              <RefreshCw class="mt-0.5 h-4 w-4 shrink-0 animate-spin text-brand" />
              <div class="min-w-0 flex-1">
                <p class="text-sm font-medium text-ink">{{ stage || 'Menyiapkan B-Roll...' }}</p>
                <div class="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-deep">
                  <div class="h-full bg-brand transition-all" :style="{ width: `${progress}%` }"></div>
                </div>
              </div>
              <span class="shrink-0 font-mono text-[11px] text-mist">{{ progress }}%</span>
            </div>
            <button
              type="button"
              class="h-8 rounded-chip border border-edge bg-raise px-3 text-[11px] font-medium text-ink transition-colors hover:bg-edge"
              @click="emit('cancel')"
            >
              Batalkan
            </button>
          </div>

          <div v-if="error" class="rounded-card border border-signal/60 bg-signal/10 p-3 text-sm text-ink" role="alert">
            {{ error }}
          </div>

          <div
            v-if="conflict"
            class="space-y-3 rounded-card border border-ochre/60 bg-ochre/10 p-3 text-sm text-ink"
            role="alertdialog"
            aria-label="Konfirmasi rentang B-Roll"
          >
            <p class="font-medium">Rentang ini sudah berisi klip B-Roll otomatis.</p>
            <p class="text-[11px] leading-relaxed text-mist">{{ conflict }}</p>
            <div class="flex flex-wrap gap-2">
              <button
                type="button"
                class="h-8 rounded-chip bg-signal px-3 text-[11px] font-semibold text-deep transition-colors hover:brightness-110 disabled:opacity-50"
                :disabled="isGenerating"
                @click="emit('resolve-conflict', 'replace')"
              >
                Ganti klip di rentang ini
              </button>
              <button
                type="button"
                class="h-8 rounded-chip border border-brand/40 bg-brand/15 px-3 text-[11px] font-semibold text-brand transition-colors hover:bg-brand/25 disabled:opacity-50"
                :disabled="isGenerating"
                @click="emit('resolve-conflict', 'track_above')"
              >
                Tambahkan di track lain
              </button>
              <button
                type="button"
                class="h-8 rounded-chip border border-edge bg-raise px-3 text-[11px] font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
                :disabled="isGenerating"
                @click="emit('cancel-conflict')"
              >
                Batal
              </button>
            </div>
            <p class="text-[10px] leading-relaxed text-mist">
              Klip manual tidak pernah ditimpa. "Ganti" hanya mengganti klip otomatis di rentang ini.
            </p>
          </div>

          <div v-if="analysis" class="space-y-3 rounded-card border border-edge bg-raise/50 p-4">
            <div class="flex items-center justify-between gap-2">
              <span class="text-[10px] uppercase tracking-wide text-mist">Hasil analisis</span>
              <span
                class="rounded-chip border px-2 py-0.5 text-[10px] uppercase"
                :class="
                  analysis.llm_source === 'llm'
                    ? 'border-brand/40 bg-brand/15 text-brand'
                    : 'border-ochre/40 bg-ochre/15 text-ochre'
                "
              >
                {{ analysis.llm_source === 'llm' ? 'LLM Context' : 'Heuristik' }}
              </span>
            </div>

            <div class="space-y-0.5">
              <p class="text-[11px] text-mist">
                Keyword dibuat oleh:
                <span
                  class="font-medium"
                  :class="analysis.keyword_source === 'gemini' ? 'text-brand' : 'text-ochre'"
                >
                  {{ analysis.keyword_source === 'gemini' ? 'Gemini' : 'Mode cadangan' }}
                </span>
                <span
                  v-if="analysis.keyword_source !== 'gemini' && (analysis.fallback_label || analysis.fallback_reason)"
                  class="break-words text-[10px] text-mist/80"
                >
                  ({{ analysis.fallback_label || analysis.fallback_reason }})
                </span>
              </p>
            </div>

            <div class="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
              <div class="min-w-0">
                <span class="block text-[10px] text-mist">Lagu terdeteksi</span>
                <span class="break-words font-medium text-ink">{{ analysis.song_title }}</span>
                <span
                  v-if="analysis.title_detected_automatically"
                  class="ml-1 rounded-chip border border-brand/40 bg-brand/15 px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide text-brand"
                  title="Judul dibaca dari tag ID3 atau nama file; bisa diubah lewat kolom judul/suasana."
                >
                  terdeteksi otomatis
                </span>
              </div>
              <div class="min-w-0">
                <span class="block text-[10px] text-mist">Artis / Genre</span>
                <span class="break-words text-ink">
                  {{ analysis.artist || '—' }}{{ analysis.genre ? ` • ${analysis.genre}` : '' }}
                </span>
              </div>
              <div>
                <span class="block text-[10px] text-mist">Mood</span>
                <span class="font-medium text-ochre">{{ analysis.mood }}</span>
              </div>
              <div>
                <span class="block text-[10px] text-mist">Tempo / Durasi</span>
                <span class="font-mono tabular-nums text-ink">
                  {{ analysis.bpm }} BPM • {{ analysis.duration }}s
                </span>
              </div>
            </div>

            <div class="font-mono text-[10px] leading-relaxed text-mist">
              {{ analysis.segments?.length || 0 }} segmen · mode
              {{ analysis.mode === 'precision' ? 'Presisi' : 'Lengkap' }} · tema
              "{{ analysis.visual_theme || '—' }}"{{ analysis.theme_reused ? ' (dipakai ulang)' : '' }} ·
              sumber {{ analysis.context_source }} •
              STT: {{ analysis.transcription?.used ? 'dipakai' : (analysis.transcription?.reason || 'tidak ada') }}
            </div>
            <div
              v-if="analysis.range_start !== undefined"
              class="flex flex-wrap items-center gap-2 font-mono text-[10px] text-mist"
            >
              <span class="rounded-chip bg-panel px-1.5 py-0.5">
                Rentang {{ formatMmss(analysis.range_start) }}–{{ formatMmss(analysis.range_end) }}
              </span>
              <span class="rounded-chip bg-panel px-1.5 py-0.5">
                Gemini {{ analysis.api_calls?.gemini ?? 1 }}×
              </span>
              <span class="rounded-chip bg-panel px-1.5 py-0.5">
                Pixabay {{ analysis.api_calls?.pixabay ?? '-' }}×
              </span>
            </div>

            <div class="flex flex-wrap gap-1.5">
              <span
                v-for="(segment, index) in analysis.segments"
                :key="index"
                class="rounded-chip bg-panel px-1.5 py-0.5 text-[9px] uppercase text-mist"
                :title="segment.search_query"
              >
                {{ segment.mood }} · {{ segment.start }}–{{ segment.end }}s
              </span>
            </div>

            <div
              v-if="analysis.near_theme_segments && analysis.near_theme_segments.length"
              class="space-y-1 rounded-chip border border-ochre/40 bg-ochre/10 p-2 text-[11px] leading-relaxed text-ochre"
            >
              <p class="font-semibold">
                {{ analysis.near_theme_segments.length }} segmen memakai klip netral
                (tema terdekat):
              </p>
              <p
                v-for="(segment, index) in analysis.near_theme_segments"
                :key="`near-${index}`"
                class="break-words"
              >
                <span class="rounded-chip border border-ochre/50 bg-ochre/15 px-1 py-0.5 text-[9px] font-medium uppercase">
                  tema terdekat
                </span>
                {{ formatMmss(segment.start) }}–{{ formatMmss(segment.end) }} ·
                "{{ segment.keyword }}" tidak cocok (subjek: {{ segment.subject || '—' }}),
                dipakai "{{ segment.query }}"
              </p>
            </div>

            <div
              v-if="analysis.unfilled_segments && analysis.unfilled_segments.length"
              class="space-y-1 rounded-chip border border-ochre/40 bg-ochre/10 p-2 text-[11px] leading-relaxed text-ochre"
            >
              <p class="font-semibold">Segmen yang tidak terisi ({{ analysis.unfilled_segments.length }}):</p>
              <p
                v-for="(segment, index) in analysis.unfilled_segments"
                :key="`unfilled-${index}`"
                class="break-words"
              >
                {{ formatMmss(segment.start) }}–{{ formatMmss(segment.end) }} ·
                "{{ segment.query }}" — {{ segment.reason }}
              </p>
            </div>

            <button
              v-if="undoToken"
              type="button"
              class="flex h-8 items-center gap-1.5 rounded-chip border border-edge bg-raise px-3 text-[11px] font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
              :disabled="isUndoing"
              @click="emit('undo')"
            >
              <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': isUndoing }" />
              Urungkan generate terakhir
            </button>
          </div>

          <div
            v-if="analysis && analysis.topic_is_game"
            class="rounded-card border border-ochre/50 bg-ochre/10 p-3 text-[11px] leading-relaxed text-ochre"
          >
            Rekaman gameplay berhak cipta umumnya tidak tersedia di stok gratis; hasil berupa
            tema terdekat atau klip berlisensi terbuka dari Wikimedia/Internet Archive. Periksa
            lisensi sebelum memakai.
          </div>

          <div v-if="displayWarnings.length" class="space-y-1 rounded-card border border-edge bg-raise/50 p-3 text-[11px] text-ochre">
            <p v-for="(warning, index) in displayWarnings" :key="index">{{ warning }}</p>
          </div>
        </div>

        <footer class="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-edge p-4">
          <p class="hidden max-w-[240px] text-[11px] leading-relaxed text-mist sm:block">
            Generate otomatis selalu menaruh klip di V1. Regenerate pada rentang yang sama akan
            mengganti klip V1 di rentang itu. “Generate lagi” menambahkan rentang berikutnya tanpa
            menimpa hasil lama.
          </p>
          <div class="ml-auto flex flex-wrap items-center gap-2">
            <button
              type="button"
              class="h-9 rounded-chip border border-edge bg-raise px-3 text-[11px] font-medium text-mist transition-colors hover:bg-edge disabled:opacity-50"
              :disabled="isGenerating"
              title="Untuk project lama: pindahkan klip B-Roll otomatis dari V2+ ke V1 (manual, bisa diurungkan)"
              @click="emit('move-to-v1')"
            >
              Pindahkan klip otomatis ke V1
            </button>
            <button
              type="button"
              class="h-9 rounded-chip border border-edge bg-raise px-4 text-sm font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
              :disabled="isGenerating"
              @click="emit('close')"
            >
              Tutup
            </button>
            <button
              v-if="analysis && nextRange.available"
              type="button"
              class="flex h-9 items-center gap-1.5 rounded-chip border border-brand/40 bg-brand/15 px-3 text-xs font-semibold text-brand transition-colors hover:bg-brand/25 disabled:opacity-50"
              :disabled="isGenerating"
              @click="emit('generate-next')"
            >
              <WandSparkles class="h-3.5 w-3.5" />
              Generate lagi {{ formatMmss(nextRange.start) }}–{{ formatMmss(nextRange.end) }}
            </button>
              <button
                type="button"
                class="flex h-9 items-center gap-2 rounded-chip bg-brand px-4 text-sm font-semibold text-deep transition-colors hover:brightness-110 disabled:opacity-50"
                :disabled="!canSubmit"
                @click="emit('submit')"
              >
                <LoaderCircle v-if="isGenerating" class="h-4 w-4 animate-spin" />
                <WandSparkles v-else class="h-4 w-4" />
                <span>{{ isGenerating ? 'Menganalisis...' : 'Generate B-Roll' }}</span>
              </button>
          </div>
        </footer>
      </div>
    </div>
  </Teleport>
</template>
