<script setup>
import { Captions, Scissors, WandSparkles } from 'lucide-vue-next'

defineProps({
  isGenerating: { type: Boolean, default: false },
  windowCount: { type: Number, default: 0 },
  usedDuration: { type: Number, default: 0 },
})

const emit = defineEmits(['generate', 'subtitle'])

const formatSeconds = (value) => {
  const total = Math.max(0, Math.round(Number(value) || 0))
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}
</script>

<template>
  <div
    class="flex shrink-0 flex-wrap items-center gap-3 border-b border-edge bg-panel/80 px-4 py-2.5"
    role="region"
    aria-label="Langkah berikutnya"
  >
    <div class="flex min-w-0 flex-1 items-center gap-2.5">
      <div class="flex h-8 w-8 shrink-0 items-center justify-center rounded-chip bg-brand/15 text-brand">
        <Scissors class="h-4 w-4" />
      </div>
      <div class="min-w-0">
        <p class="text-xs font-semibold text-ink">
          Sunting lagu dulu, lalu buat B-Roll
        </p>
        <p class="text-[11px] leading-relaxed text-mist">
          Trim, split, dan geser klip audio sesuka hati. B-Roll &amp; subtitle mengikuti hasil suntingan
          ({{ windowCount }} klip audio · {{ formatSeconds(usedDuration) }} dipakai). Perubahan volume/fade
          tidak memengaruhi analisis.
        </p>
      </div>
    </div>
    <div class="flex shrink-0 items-center gap-2">
      <button
        type="button"
        class="flex h-9 items-center gap-2 rounded-chip border border-brand/40 bg-brand/15 px-3 text-xs font-semibold text-brand transition-colors hover:bg-brand/25 disabled:opacity-50"
        :disabled="isGenerating"
        @click="emit('subtitle')"
      >
        <Captions class="h-3.5 w-3.5" />
        Auto subtitle
      </button>
      <button
        type="button"
        class="flex h-9 items-center gap-2 rounded-chip bg-brand px-4 text-xs font-semibold text-deep transition-colors hover:brightness-110 disabled:opacity-50"
        :disabled="isGenerating"
        @click="emit('generate')"
      >
        <WandSparkles class="h-3.5 w-3.5" />
        Generate B-Roll
      </button>
    </div>
  </div>
</template>
