<script setup>
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  Layers,
  Magnet,
  RefreshCw,
  Scissors,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-vue-next'

defineProps({
  zoom: { type: Number, default: 1 },
  minZoom: { type: Number, default: 0.5 },
  maxZoom: { type: Number, default: 8 },
  snapEnabled: { type: Boolean, default: true },
  hasSelection: { type: Boolean, default: false },
  canSplit: { type: Boolean, default: false },
  canTrimFront: { type: Boolean, default: false },
  canTrimBack: { type: Boolean, default: false },
  clipCount: { type: Number, default: 0 },
})

const emit = defineEmits([
  'zoom-in',
  'zoom-out',
  'fit',
  'toggle-snap',
  'split',
  'trim-front',
  'trim-back',
  'delete',
  'refresh',
  'add-track',
])
</script>

<template>
  <div class="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-edge bg-panel px-3">
    <div class="flex items-center gap-1.5">
      <span class="mr-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-mist">
        Timeline
      </span>
      <span class="rounded-chip bg-deep/60 px-1.5 py-0.5 font-mono text-[10px] text-mist">
        {{ clipCount }} klip
      </span>
      <span class="mx-1 h-4 w-px bg-edge" aria-hidden="true"></span>
      <button
        type="button"
        class="flex h-7 items-center gap-1 rounded-chip px-2 text-[11px] text-mist transition-colors hover:bg-raise hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
        title="Bagi klip di posisi playhead"
        :disabled="!canSplit"
        @click="emit('split')"
      >
        <Scissors class="h-3.5 w-3.5" />
        <span class="hidden sm:inline">Split</span>
      </button>
      <button
        type="button"
        class="flex h-7 items-center gap-1 rounded-chip px-2 text-[11px] text-mist transition-colors hover:bg-raise hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
        title="Potong depan: hapus klip dari awal sampai playhead (Q)"
        :disabled="!canTrimFront"
        @click="emit('trim-front')"
      >
        <ArrowLeftToLine class="h-3.5 w-3.5" />
        <span class="hidden sm:inline">Potong depan</span>
      </button>
      <button
        type="button"
        class="flex h-7 items-center gap-1 rounded-chip px-2 text-[11px] text-mist transition-colors hover:bg-raise hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
        title="Potong belakang: hapus klip dari playhead sampai akhir (W)"
        :disabled="!canTrimBack"
        @click="emit('trim-back')"
      >
        <ArrowRightToLine class="h-3.5 w-3.5" />
        <span class="hidden sm:inline">Potong belakang</span>
      </button>
      <button
        type="button"
        class="flex h-7 items-center gap-1 rounded-chip px-2 text-[11px] text-mist transition-colors hover:bg-raise hover:text-ink"
        title="Tambah track video baru"
        @click="emit('add-track')"
      >
        <Layers class="h-3.5 w-3.5" />
        <span class="hidden sm:inline">Tambah track</span>
      </button>
      <button
        type="button"
        class="flex h-7 items-center gap-1 rounded-chip px-2 text-[11px] text-mist transition-colors hover:bg-signal/15 hover:text-signal disabled:cursor-not-allowed disabled:opacity-35"
        title="Hapus klip terpilih (Delete)"
        :disabled="!hasSelection"
        @click="emit('delete')"
      >
        <Trash2 class="h-3.5 w-3.5" />
        <span class="hidden sm:inline">Hapus</span>
      </button>
    </div>

    <div class="flex items-center gap-1.5">
      <div class="hidden items-center gap-2 text-[10px] text-mist lg:flex">
        <span class="flex items-center gap-1">
          <span class="h-2 w-2 rounded-[2px] bg-brand"></span>A-Roll
        </span>
        <span class="flex items-center gap-1">
          <span class="h-2 w-2 rounded-[2px] bg-ochre"></span>B-Roll
        </span>
        <span class="flex items-center gap-1">
          <span class="h-2 w-2 rounded-[2px] bg-moss"></span>Internal
        </span>
        <span class="mx-1 h-4 w-px bg-edge" aria-hidden="true"></span>
      </div>

      <button
        type="button"
        class="flex h-7 w-7 items-center justify-center rounded-chip transition-colors"
        :class="
          snapEnabled
            ? 'bg-brand/15 text-brand'
            : 'text-mist hover:bg-raise hover:text-ink'
        "
        :title="snapEnabled ? 'Snap aktif' : 'Snap nonaktif'"
        :aria-pressed="snapEnabled"
        @click="emit('toggle-snap')"
      >
        <Magnet class="h-3.5 w-3.5" />
      </button>
      <span class="mx-0.5 h-4 w-px bg-edge" aria-hidden="true"></span>
      <button
        type="button"
        class="flex h-7 w-7 items-center justify-center rounded-chip text-mist transition-colors hover:bg-raise hover:text-ink disabled:opacity-35"
        title="Perkecil timeline"
        :disabled="zoom <= minZoom"
        @click="emit('zoom-out')"
      >
        <ZoomOut class="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        class="h-7 min-w-[42px] rounded-chip px-1 font-mono text-[10px] text-mist transition-colors hover:bg-raise hover:text-ink"
        title="Sesuaikan timeline dengan lebar layar"
        @click="emit('fit')"
      >
        {{ Math.round(zoom * 100) }}%
      </button>
      <button
        type="button"
        class="flex h-7 w-7 items-center justify-center rounded-chip text-mist transition-colors hover:bg-raise hover:text-ink disabled:opacity-35"
        title="Perbesar timeline"
        :disabled="zoom >= maxZoom"
        @click="emit('zoom-in')"
      >
        <ZoomIn class="h-3.5 w-3.5" />
      </button>
      <span class="mx-0.5 h-4 w-px bg-edge" aria-hidden="true"></span>
      <button
        type="button"
        class="flex h-7 w-7 items-center justify-center rounded-chip text-mist transition-colors hover:bg-raise hover:text-ink"
        title="Segarkan timeline"
        aria-label="Segarkan timeline"
        @click="emit('refresh')"
      >
        <RefreshCw class="h-3.5 w-3.5" />
      </button>
    </div>
  </div>
</template>
