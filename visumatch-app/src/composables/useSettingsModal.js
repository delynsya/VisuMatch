import { ref } from 'vue'

const isOpen = ref(false)
const activeTab = ref('profil')

const VALID_TABS = new Set(['profil', 'keamanan', 'langganan', 'hapus'])

export function useSettingsModal() {
  const open = (tab) => {
    activeTab.value = tab && VALID_TABS.has(tab) ? tab : 'profil'
    isOpen.value = true
  }

  const close = () => {
    isOpen.value = false
  }

  const toggle = () => {
    isOpen.value = !isOpen.value
  }

  return { isOpen, activeTab, open, close, toggle }
}
