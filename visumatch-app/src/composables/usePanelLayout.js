import { ref, watch } from 'vue'
import { clamp } from '../utils/time'

const STORAGE_KEY = 'visumatch.workspace.layout'

function readStored() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
  } catch {
    return {}
  }
}

const stored = readStored()

export function usePanelLayout() {
  const leftWidth = ref(clamp(stored.leftWidth ?? 296, 248, 440))
  const rightWidth = ref(clamp(stored.rightWidth ?? 304, 264, 440))
  const timelineHeight = ref(clamp(stored.timelineHeight ?? 286, 196, 460))
  const leftCollapsed = ref(Boolean(stored.leftCollapsed))
  const rightCollapsed = ref(Boolean(stored.rightCollapsed))

  const setLeftWidth = (value) => {
    leftWidth.value = clamp(value, 248, 440)
  }

  const setRightWidth = (value) => {
    rightWidth.value = clamp(value, 264, 440)
  }

  const setTimelineHeight = (value) => {
    timelineHeight.value = clamp(value, 196, 460)
  }

  watch(
    [leftWidth, rightWidth, timelineHeight, leftCollapsed, rightCollapsed],
    () => {
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            leftWidth: leftWidth.value,
            rightWidth: rightWidth.value,
            timelineHeight: timelineHeight.value,
            leftCollapsed: leftCollapsed.value,
            rightCollapsed: rightCollapsed.value,
          }),
        )
      } catch {
        // storage unavailable
      }
    },
  )

  return {
    leftWidth,
    rightWidth,
    timelineHeight,
    leftCollapsed,
    rightCollapsed,
    setLeftWidth,
    setRightWidth,
    setTimelineHeight,
  }
}
