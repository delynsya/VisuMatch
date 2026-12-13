<script setup>
import { ref, watch } from 'vue'
import {
  ArrowLeft,
  Check,
  Download,
  PanelLeft,
  PanelRight,
  Redo2,
  RefreshCw,
  Save,
  Undo2,
  Upload,
  UserRound,
  WandSparkles,
} from 'lucide-vue-next'
import logoImage from '../../assets/Logo.png'

const props = defineProps({
  projectName: { type: String, default: '' },
  resolution: { type: String, default: '16:9' },
  canUndo: { type: Boolean, default: false },
  canRedo: { type: Boolean, default: false },
  isSaving: { type: Boolean, default: false },
  isSaved: { type: Boolean, default: false },
  isUploading: { type: Boolean, default: false },
  pipelineSteps: { type: Array, default: () => [] },
  showPipelineStatus: { type: Boolean, default: true },
  leftCollapsed: { type: Boolean, default: false },
  rightCollapsed: { type: Boolean, default: false },
})

const emit = defineEmits([
  'back',
  'rename',
  'undo',
  'redo',
  'save',
  'export',
  'upload-aroll',
  'open-ai',
  'toggle-left',
  'toggle-right',
  'open-settings',
])

const draftName = ref(props.projectName)
const isEditing = ref(false)

watch(
  () => props.projectName,
  (value) => {
    if (!isEditing.value) draftName.value = value
  },
)

const startEditing = (event) => {
  isEditing.value = true
  draftName.value = props.projectName
  requestAnimationFrame(() => {
    event?.target?.select?.()
  })
}

const commitName = () => {
  if (!isEditing.value) return
  isEditing.value = false
  const trimmed = draftName.value.trim()
  if (!trimmed) {
    draftName.value = props.projectName
    return
  }
  if (trimmed !== props.projectName) {
    emit('rename', trimmed)
  }
}

const cancelEditing = () => {
  isEditing.value = false
  draftName.value = props.projectName
}

const stateClass = (state) => {
  if (state === 'selesai') return 'bg-moss'
  if (state === 'memproses') return 'bg-ochre'
  if (state === 'gagal') return 'bg-signal'
  return 'bg-edge'
}
</script>

<template>
  <header
    class="flex h-[56px] shrink-0 items-center justify-between gap-3 border-b border-edge bg-panel px-3"
  >
    <div class="flex min-w-0 items-center gap-2">
      <button
        type="button"
        class="flex h-9 w-9 shrink-0 items-center justify-center rounded-chip border border-edge bg-raise text-mist transition-colors hover:bg-edge hover:text-ink"
        title="Kembali ke dashboard"
        aria-label="Kembali ke dashboard"
        @click="emit('back')"
      >
        <ArrowLeft class="h-4 w-4" />
      </button>

      <button
        type="button"
        class="hidden h-9 w-9 shrink-0 items-center justify-center rounded-chip text-mist transition-colors hover:bg-raise hover:text-ink sm:flex"
        :class="{ 'text-brand': !leftCollapsed }"
        title="Tampilkan atau sembunyikan panel aset"
        aria-label="Tampilkan atau sembunyikan panel aset"
        @click="emit('toggle-left')"
      >
        <PanelLeft class="h-4 w-4" />
      </button>

      <img
        :src="logoImage"
        alt="VisuMatch"
        class="ml-0.5 hidden h-7 w-auto shrink-0 select-none sm:block"
        draggable="false"
      />

      <span class="hidden h-6 w-px bg-edge sm:block" aria-hidden="true"></span>

      <div class="flex min-w-0 items-center gap-2">
        <input
          v-model="draftName"
          type="text"
          class="min-w-0 max-w-[190px] truncate rounded-chip border border-transparent bg-transparent px-2 py-1 text-sm font-medium text-ink outline-none transition-colors hover:border-edge focus:border-brand focus:bg-raise md:max-w-[260px]"
          :class="{ 'border-edge bg-raise': isEditing }"
          aria-label="Nama proyek"
          spellcheck="false"
          @focus="startEditing"
          @blur="commitName"
          @keyup.enter="$event.target.blur()"
          @keyup.escape="cancelEditing"
        />
        <span
          class="hidden shrink-0 rounded-chip border border-edge bg-raise px-1.5 py-0.5 font-mono text-[10px] text-mist md:inline"
        >
          {{ resolution }}
        </span>
      </div>

      <div
        v-if="showPipelineStatus && pipelineSteps.length"
        class="ml-2 hidden items-center gap-2 rounded-chip border border-edge bg-raise/60 px-2.5 py-1 xl:flex"
        aria-label="Status pipeline"
      >
        <template v-for="(step, idx) in pipelineSteps" :key="step.key">
          <div class="flex items-center gap-1.5">
            <span
              class="h-1.5 w-1.5 rounded-full"
              :class="stateClass(step.state)"
            ></span>
            <span
              class="text-[11px]"
              :class="
                step.state === 'belum'
                  ? 'text-mist'
                  : step.state === 'gagal'
                    ? 'text-signal'
                    : 'text-ink'
              "
            >
              {{ step.label }}
            </span>
          </div>
          <span
            v-if="idx < pipelineSteps.length - 1"
            class="text-edge"
            aria-hidden="true"
            >·</span
          >
        </template>
      </div>
    </div>

    <div class="flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        class="flex h-9 w-9 items-center justify-center rounded-chip text-mist transition-colors hover:bg-raise hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
        title="Undo perubahan timing"
        aria-label="Undo"
        :disabled="!canUndo"
        @click="emit('undo')"
      >
        <Undo2 class="h-4 w-4" />
      </button>
      <button
        type="button"
        class="flex h-9 w-9 items-center justify-center rounded-chip text-mist transition-colors hover:bg-raise hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
        title="Redo perubahan timing"
        aria-label="Redo"
        :disabled="!canRedo"
        @click="emit('redo')"
      >
        <Redo2 class="h-4 w-4" />
      </button>

      <span class="mx-1 hidden h-6 w-px bg-edge sm:block" aria-hidden="true"></span>

      <button
        type="button"
        class="hidden h-9 items-center gap-1.5 rounded-chip border border-edge bg-raise px-2.5 text-xs font-medium text-ink transition-colors hover:bg-edge lg:flex"
        title="Unggah berkas audio atau video A-Roll"
        :disabled="isUploading"
        @click="emit('upload-aroll')"
      >
        <Upload class="h-3.5 w-3.5 text-mist" />
        <span>{{ isUploading ? 'Mengunggah' : 'A-Roll' }}</span>
      </button>

      <button
        type="button"
        class="hidden h-9 items-center gap-1.5 rounded-chip border border-edge bg-raise px-2.5 text-xs font-medium text-ink transition-colors hover:bg-edge lg:flex"
        title="Buat B-Roll AI dari audio"
        @click="emit('open-ai')"
      >
        <WandSparkles class="h-3.5 w-3.5 text-brand" />
        <span>AI B-roll</span>
      </button>

      <button
        type="button"
        class="flex h-9 items-center gap-1.5 rounded-chip border border-edge bg-raise px-3 text-xs font-medium text-ink transition-colors hover:bg-edge disabled:opacity-50"
        :disabled="isSaving"
        title="Simpan perubahan"
        @click="emit('save')"
      >
        <RefreshCw v-if="isSaving" class="h-3.5 w-3.5 animate-spin" />
        <Check v-else-if="isSaved" class="h-3.5 w-3.5 text-moss" />
        <Save v-else class="h-3.5 w-3.5 text-mist" />
        <span class="hidden sm:inline">{{ isSaving ? 'Menyimpan' : 'Simpan' }}</span>
      </button>

      <button
        type="button"
        class="flex h-9 items-center gap-1.5 rounded-chip border border-brand/50 bg-brand px-3 text-xs font-semibold text-deep transition-colors hover:brightness-110"
        title="Ekspor video MP4 atau timeline XML/EDL"
        @click="emit('export')"
      >
        <Download class="h-3.5 w-3.5" />
        <span>Export</span>
      </button>

      <button
        type="button"
        class="flex h-9 w-9 items-center justify-center rounded-chip text-mist transition-colors hover:bg-raise hover:text-ink"
        title="Pengaturan akun"
        aria-label="Pengaturan akun"
        @click="emit('open-settings')"
      >
        <UserRound class="h-4 w-4" />
      </button>

      <button
        type="button"
        class="hidden h-9 w-9 items-center justify-center rounded-chip text-mist transition-colors hover:bg-raise hover:text-ink sm:flex"
        :class="{ 'text-brand': !rightCollapsed }"
        title="Tampilkan atau sembunyikan panel properti"
        aria-label="Tampilkan atau sembunyikan panel properti"
        @click="emit('toggle-right')"
      >
        <PanelRight class="h-4 w-4" />
      </button>
    </div>
  </header>
</template>
