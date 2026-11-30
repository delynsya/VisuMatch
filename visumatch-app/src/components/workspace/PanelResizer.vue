<script setup>
import { onBeforeUnmount } from 'vue'

defineProps({
  orientation: {
    type: String,
    default: 'vertical',
  },
  label: {
    type: String,
    default: 'Ubah ukuran panel',
  },
})

const emit = defineEmits(['start', 'move', 'end'])

let active = false
let startX = 0
let startY = 0

const onPointerMove = (event) => {
  if (!active) return
  emit('move', event.clientX - startX, event.clientY - startY)
}

const onPointerUp = () => {
  if (!active) return
  active = false
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  emit('end')
}

const onPointerDown = (event) => {
  if (event.button !== undefined && event.button !== 0) return
  event.preventDefault()
  active = true
  startX = event.clientX
  startY = event.clientY
  try {
    event.currentTarget?.setPointerCapture?.(event.pointerId)
  } catch {
    // pointer capture unsupported in this context
  }
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  emit('start')
}

onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
})
</script>

<template>
  <div
    role="separator"
    :aria-orientation="orientation === 'vertical' ? 'vertical' : 'horizontal'"
    :aria-label="label"
    :class="[
      'group relative z-20 flex shrink-0 items-center justify-center bg-transparent',
      orientation === 'vertical'
        ? 'w-2 cursor-col-resize'
        : 'h-2 w-full cursor-row-resize',
    ]"
    @pointerdown.prevent="onPointerDown"
  >
    <span
      :class="[
        'rounded-full bg-edge transition-colors group-hover:bg-brand',
        orientation === 'vertical' ? 'h-10 w-[3px]' : 'h-[3px] w-10',
      ]"
    />
  </div>
</template>
