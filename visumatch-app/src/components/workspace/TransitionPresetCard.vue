<script setup>
import { computed, ref } from 'vue'
import { transitionLayerStyle } from '../../utils/transitions'

const props = defineProps({
  preset: { type: Object, required: true },
})

const emit = defineEmits(['apply'])

const hovered = ref(false)

const progress = computed(() => (hovered.value ? 1 : 0))

const outgoingStyle = computed(() => ({
  ...transitionLayerStyle({
    type: props.preset.key,
    progress: progress.value,
    role: 'outgoing',
  }),
  transition: 'opacity 500ms ease, transform 500ms ease, filter 500ms ease, clip-path 500ms ease',
}))

const incomingStyle = computed(() => ({
  ...transitionLayerStyle({
    type: props.preset.key,
    progress: progress.value,
    role: 'incoming',
  }),
  transition: 'opacity 500ms ease, transform 500ms ease, filter 500ms ease, clip-path 500ms ease',
}))

const onDragStart = (event) => {
  if (!event.dataTransfer) return
  event.dataTransfer.setData('application/x-visumatch-transition', props.preset.key)
  event.dataTransfer.setData('text/plain', props.preset.key)
  event.dataTransfer.effectAllowed = 'copy'
}
</script>

<template>
  <button
    type="button"
    draggable="true"
    class="group overflow-hidden rounded-card border border-edge bg-raise text-left transition-colors hover:border-brand"
    :title="`${preset.label} — ${preset.hint} Seret ke batas klip atau klik untuk menerapkan ke klip terpilih.`"
    @mouseenter="hovered = true"
    @mouseleave="hovered = false"
    @dragstart="onDragStart"
    @click="emit('apply', preset.key)"
  >
    <div class="relative aspect-video overflow-hidden bg-deep">
      <div
        class="absolute inset-0 bg-gradient-to-br from-ochre via-ochre/80 to-ochre/40"
        :style="outgoingStyle"
      ></div>
      <div
        class="absolute inset-0 bg-gradient-to-br from-brand via-brand/80 to-brand/40"
        :style="incomingStyle"
      ></div>
      <span class="absolute inset-0 flex items-center justify-center text-[10px] font-semibold text-deep/80 opacity-0 transition-opacity group-hover:opacity-100">
        Pratinjau
      </span>
    </div>
    <div class="px-2 py-1.5">
      <p class="truncate text-[11px] font-medium text-ink">{{ preset.label }}</p>
      <p class="truncate text-[9px] text-mist">{{ preset.hint }}</p>
    </div>
  </button>
</template>
