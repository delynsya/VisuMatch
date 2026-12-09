<script setup>
import { ref, onMounted, onUnmounted, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '../api'
import { useAuth } from '../stores/auth'
import { showToast } from '../toast'
import BackdropMedia from '../components/BackdropMedia.vue'
import { visibleWarnings } from '../utils/externalText'
import { Search, Plus, RefreshCw, X, Play, Edit3, Trash2 } from 'lucide-vue-next'

const router = useRouter()
const auth = useAuth()

// State Pencarian B-Roll
const searchInput = ref('')
const searchInputRef = ref(null)
const searchSource = ref('all') // all, external, internal
const isSearching = ref(false)
const searchResults = ref([])
const searchWarnings = ref([])
const searchMessage = ref('')
const activePreviewVideo = ref(null)

// Modal Buat Proyek Baru
const showCreateModal = ref(false)
const newProjectName = ref('')
const selectedResolution = ref('1080p') // 1080p (16:9), 720p (9:16), 1:1 (square)
const isCreating = ref(false)

// Modal Tambah Klip dari Pencarian ke Proyek
const showAddToProjectModal = ref(false)
const selectedSearchResult = ref(null)
const targetProjectId = ref('')
const targetStartPos = ref(0)
const targetEndPos = ref(5)
const isAddingToProject = ref(false)

// Data Proyek Pengguna dari Backend
const projects = ref([])
const isLoadingProjects = ref(true)

// Inline Rename Project State
const editingProjectId = ref(null)
const editingProjectName = ref('')
const isSavingName = ref(false)
const editInputRef = ref(null)

const loadProjects = async () => {
  isLoadingProjects.value = true
  try {
    const res = await api.getProjects()
    projects.value = res.projects || []
  } catch (err) {
    // Handled in apiRequest
  } finally {
    isLoadingProjects.value = false
  }
}

// Pintasan Keyboard "/" untuk fokus ke bilah pencarian
const handleGlobalKeyDown = (e) => {
  if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
    e.preventDefault()
    searchInputRef.value?.focus()
  }
}

// Handler Cari B-Roll
const handleSearch = async () => {
  const q = searchInput.value.trim()
  if (!q || q.length < 2) {
    showToast('Masukkan minimal 2 karakter untuk mencari B-Roll', 'info')
    return
  }

  isSearching.value = true
  searchResults.value = []
  searchWarnings.value = []
  searchMessage.value = ''

  try {
    const res = await api.searchBroll({
      q,
      source: searchSource.value,
      per_page: 12,
    })
    searchResults.value = res.results || []
    searchWarnings.value = res.warnings || []
    searchMessage.value = res.message || ''
    if (searchResults.value.length === 0) {
      showToast(searchMessage.value || `Tidak ada klip untuk "${q}".`, 'info')
    }
  } catch (err) {
    // Handled in apiRequest
  } finally {
    isSearching.value = false
  }
}

// Buka Modal Buat Proyek
const openCreateModal = () => {
  newProjectName.value = ''
  selectedResolution.value = '1080p'
  showCreateModal.value = true
}

// Eksekusi Pembuatan Proyek Baru
const handleCreateProject = async () => {
  const name = newProjectName.value.trim()
  if (!name) {
    showToast('Nama proyek wajib diisi', 'info')
    return
  }

  isCreating.value = true
  try {
    const res = await api.createProject(name, selectedResolution.value)
    if (res?.project?.project_id) {
      showToast('Proyek dibuat', 'success')
      showCreateModal.value = false
      router.push(`/workspace/${res.project.project_id}`)
    }
  } catch (err) {
    // Handled
  } finally {
    isCreating.value = false
  }
}

// Buka Modal Tambahkan ke Proyek
const openAddToProject = (item) => {
  if (projects.value.length === 0) {
    showToast('Belum ada proyek tersedia. Buat proyek terlebih dahulu.', 'info')
    openCreateModal()
    return
  }
  selectedSearchResult.value = item
  targetProjectId.value = String(projects.value[0].project_id)
  targetStartPos.value = 0
  targetEndPos.value = item.duration ? Math.min(item.duration, 5) : 5
  showAddToProjectModal.value = true
}

// Eksekusi Tambah ke Timeline Proyek
const handleExecuteAddToProject = async () => {
  if (!targetProjectId.value || !selectedSearchResult.value) return

  isAddingToProject.value = true
  try {
    const item = selectedSearchResult.value
    const payload = {
      source: item.source || (item.asset_id ? 'internal' : 'external'),
      start_pos: parseFloat(targetStartPos.value) || 0,
      end_pos: parseFloat(targetEndPos.value) || undefined,
      track_layer: 'V2',
    }

    if (payload.source === 'external') {
      payload.provider = item.provider || 'pexels'
      payload.preview_url = item.preview_url || item.thumbnail_url
      payload.q = searchInput.value || item.title
      payload.external_id = String(item.id)
    } else {
      payload.asset_id = item.asset_id || item.id
    }

    await api.addTimelineFromSearch(targetProjectId.value, payload)
    showToast('Klip B-Roll ditambahkan ke timeline', 'success')
    showAddToProjectModal.value = false
    selectedSearchResult.value = null
  } catch (err) {
    // Handled
  } finally {
    isAddingToProject.value = false
  }
}

// Inline Rename Actions
const startInlineRename = (project, event) => {
  if (event) event.stopPropagation()
  editingProjectId.value = project.project_id
  editingProjectName.value = project.project_name
  nextTick(() => {
    editInputRef.value?.focus()
    editInputRef.value?.select()
  })
}

const cancelInlineRename = (event) => {
  if (event) event.stopPropagation()
  editingProjectId.value = null
  editingProjectName.value = ''
}

const saveInlineRename = async (project, event) => {
  if (event) event.stopPropagation()
  if (isSavingName.value) return
  
  const trimmed = editingProjectName.value.trim()
  if (!trimmed) {
    showToast('Nama proyek tidak boleh kosong', 'info')
    return
  }

  if (trimmed === project.project_name) {
    cancelInlineRename()
    return
  }

  isSavingName.value = true
  try {
    const res = await api.updateProjectName(project.project_id, trimmed)
    project.project_name = res.project?.project_name || trimmed
    showToast('Nama proyek diperbarui', 'success')
    cancelInlineRename()
  } catch (err) {
    // Error handled
  } finally {
    isSavingName.value = false
  }
}

// Hapus Proyek
const handleDeleteProject = async (id, event) => {
  if (event) event.stopPropagation()
  if (!confirm('Hapus proyek ini secara permanen?')) {
    return
  }
  try {
    await api.deleteProject(id)
    showToast('Proyek dihapus', 'success')
    projects.value = projects.value.filter(p => p.project_id !== id)
  } catch (err) {
    // Handled
  }
}

const openWorkspace = (id) => {
  if (editingProjectId.value) return
  router.push(`/workspace/${id}`)
}

const formatDuration = (secs) => {
  if (!secs) return '00:00:00'
  const m = Math.floor(secs / 60)
  const s = Math.floor(secs % 60)
  return `00:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

const formatDate = (dateString) => {
  if (!dateString) return 'Baru dibuat'
  const d = new Date(dateString)
  return d.toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

const formatResolution = (res) => {
  if (res === '1080p') return '16:9 (1080p)'
  if (res === '720p') return '9:16 (720p)'
  if (res === '1:1') return '1:1 (Persegi)'
  return res || '16:9'
}

onMounted(() => {
  loadProjects()
  window.addEventListener('keydown', handleGlobalKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleGlobalKeyDown)
})
</script>

<template>
  <div class="min-h-[calc(100vh-72px)] w-full flex flex-col bg-well text-ink font-sans">
    
    <!-- ============================================== -->
    <!-- BAGIAN 1: PENCARIAN DENGAN BACKDROPMEDIA       -->
    <!-- ============================================== -->
    <div class="w-full relative border-b border-edge">
      <BackdropMedia className="py-12 px-6">
        <div class="max-w-4xl mx-auto flex flex-col gap-4">
          
          <div class="space-y-1">
            <h2 class="text-2xl font-semibold font-barlow text-ink tracking-tight">Pustaka Klip B-Roll</h2>
            <p class="text-sm text-mist">Cari dan tambahkan materi video pendukung langsung ke track timeline proyek.</p>
          </div>

          <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <div class="relative flex-1">
              <Search class="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-mist pointer-events-none" />
              <input 
                ref="searchInputRef"
                v-model="searchInput"
                @keyup.enter="handleSearch"
                type="text" 
                placeholder="Cari B-Roll, contoh: pantai sore" 
                class="w-full h-[48px] pl-12 pr-14 bg-well/90 border border-edge rounded-sm text-base text-ink placeholder:text-mist/70 outline-none focus-visible:border-signal"
              />
              <span class="absolute right-3.5 top-1/2 -translate-y-1/2 px-2 py-1 bg-bay border border-edge rounded-sm font-mono text-xs text-mist pointer-events-none tabular-nums">
                /
              </span>
            </div>

            <div class="flex items-center gap-2">
              <select 
                v-model="searchSource" 
                class="h-[48px] bg-well/90 border border-edge rounded-sm px-4 text-sm text-ink outline-none cursor-pointer focus-visible:border-signal"
              >
                <option value="all">Semua sumber</option>
                <option value="external">Eksternal</option>
                <option value="internal">Aset internal</option>
              </select>

              <button 
                type="button"
                @click="handleSearch" 
                :disabled="isSearching"
                class="h-[48px] px-6 bg-teal-tape hover:brightness-110 text-ink text-base font-medium rounded-sm border border-edge transition-colors cursor-pointer disabled:opacity-50 flex items-center justify-center shrink-0"
              >
                {{ isSearching ? 'Mencari...' : 'Cari B-Roll' }}
              </button>
            </div>
          </div>

          <!-- Peringatan Search API bila ada -->
          <div
            v-if="visibleWarnings(searchWarnings).length > 0 || searchMessage"
            class="text-sm text-ochre bg-bay/90 p-3 rounded-sm border border-edge"
          >
            <p v-for="w in visibleWarnings(searchWarnings)" :key="w">{{ w }}</p>
            <p v-if="searchMessage">{{ searchMessage }}</p>
          </div>

        </div>
      </BackdropMedia>
    </div>

    <!-- ============================================== -->
    <!-- HASIL PENCARIAN B-ROLL (CONTACT SHEET)         -->
    <!-- ============================================== -->
    <div v-if="isSearching" class="max-w-7xl mx-auto w-full px-6 pt-8">
      <div class="flex items-center justify-between pb-3 mb-4 border-b border-edge">
        <span class="text-sm font-mono text-mist uppercase">Pemuatan Klip Contact Sheet</span>
      </div>
      <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
        <div 
          v-for="n in 6" 
          :key="n" 
          class="aspect-video bg-bay border border-edge rounded-[2px] animate-pulse"
        ></div>
      </div>
    </div>

    <div v-else-if="searchResults.length > 0" class="max-w-7xl mx-auto w-full px-6 pt-8">
      <div class="flex items-center justify-between pb-3 mb-4 border-b border-edge">
        <span class="text-sm font-mono text-mist uppercase">
          Hasil Contact Sheet: {{ searchResults.length }} klip ditemukan
        </span>
        <button 
          type="button" 
          @click="searchResults = []"
          class="text-sm text-mist hover:text-ink cursor-pointer"
        >
          Tutup hasil
        </button>
      </div>

      <!-- Contact Sheet: Rapat, Garis bawah sumber (ochre eksternal, moss internal), Durasi Barlow di pojok -->
      <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
        <div 
          v-for="item in searchResults" 
          :key="item.id" 
          class="bg-bay border border-edge rounded-[2px] flex flex-col justify-between overflow-hidden"
          :class="item.source === 'internal' || item.asset_id ? 'border-b-2 border-b-moss' : 'border-b-2 border-b-ochre'"
        >
          <!-- Thumbnail & Preview Hover -->
          <div 
            class="relative aspect-video bg-well overflow-hidden cursor-pointer"
            @mouseenter="activePreviewVideo = item.id"
            @mouseleave="activePreviewVideo = null"
          >
            <video 
              v-if="activePreviewVideo === item.id && item.preview_url"
              :src="item.preview_url"
              autoplay
              muted
              loop
              playsinline
              class="w-full h-full object-cover"
            ></video>
            <img 
              v-else 
              :src="item.thumbnail_url" 
              :alt="item.title" 
              class="w-full h-full object-cover" 
            />

            <!-- Durasi dalam Barlow di pojok -->
            <span v-if="item.duration" class="absolute bottom-1 right-1 bg-well/90 px-1.5 py-0.5 rounded-[2px] text-xs text-ink font-barlow tabular-nums">
              {{ item.duration }}s
            </span>
          </div>

          <!-- Info & Tombol Aksi -->
          <div class="p-2.5 flex flex-col justify-between flex-1 gap-2.5">
            <span class="text-xs text-ink font-sans line-clamp-1" :title="item.title">
              {{ item.title || 'Klip B-Roll' }}
            </span>
            
            <button 
              type="button"
              @click="openAddToProject(item)"
              class="w-full h-[36px] bg-well hover:bg-edge text-ink text-xs font-medium rounded-[2px] border border-edge transition-colors cursor-pointer flex items-center justify-center"
            >
              Tambahkan ke proyek
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- ============================================== -->
    <!-- BAGIAN 2: DAFTAR PROYEK (TABEL PADAT)          -->
    <!-- ============================================== -->
    <div class="max-w-7xl mx-auto w-full px-6 py-10 flex-grow flex flex-col">
      
      <!-- Baris Judul & Tombol Aksi Utama -->
      <div class="flex items-center justify-between pb-5 mb-5 border-b border-edge">
        <div class="flex items-baseline gap-4">
          <h1 class="text-3xl font-semibold font-barlow text-ink tracking-tight">Proyek</h1>
          <span class="text-sm text-mist font-mono tabular-nums">{{ projects.length }} proyek terdaftar</span>
        </div>
        
        <div class="flex items-center gap-3">
          <button 
            type="button"
            @click="loadProjects" 
            class="h-[44px] px-4 bg-well hover:bg-edge text-mist hover:text-ink rounded-sm border border-edge text-base transition-colors cursor-pointer flex items-center gap-2"
            aria-label="Segarkan daftar proyek"
          >
            <RefreshCw class="w-4 h-4" />
            <span class="hidden sm:inline">Segarkan</span>
          </button>
          
          <button 
            type="button"
            @click="openCreateModal"
            class="h-[44px] px-5 bg-teal-tape hover:brightness-110 text-ink text-base font-medium rounded-sm border border-edge transition-colors cursor-pointer flex items-center gap-2"
          >
            <Plus class="w-4 h-4" />
            <span>Buat proyek</span>
          </button>
        </div>
      </div>

      <!-- State Memuat Proyek -->
      <div v-if="isLoadingProjects" class="py-20 text-center text-sm text-mist font-mono">
        Memuat data proyek...
      </div>

      <!-- State Kosong: Ajakan Bertindak -->
      <div v-else-if="projects.length === 0" class="py-20 text-center bg-bay border border-edge rounded-sm my-4 p-8">
        <p class="text-base text-ink mb-2 font-medium">Belum ada proyek yang dibuat.</p>
        <p class="text-sm text-mist mb-6 max-w-md mx-auto">
          Mulai dengan membuat proyek baru untuk menyusun klip video B-Roll secara otomatis berdasarkan narasi audio Anda.
        </p>
        <button 
          type="button"
          @click="openCreateModal" 
          class="h-[44px] px-6 bg-teal-tape hover:brightness-110 text-ink text-base font-medium rounded-sm border border-edge transition-colors cursor-pointer inline-flex items-center gap-2"
        >
          <Plus class="w-4 h-4" />
          <span>Buat proyek sekarang</span>
        </button>
      </div>

      <!-- Tabel Padat Proyek (TIDAK ADA kolom atau lencana status) -->
      <div v-else class="border border-edge rounded-sm overflow-hidden bg-bay">
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm border-collapse">
            <thead>
              <tr class="bg-well border-b border-edge text-mist font-mono uppercase text-xs">
                <th class="py-3 px-4 font-medium">Nama</th>
                <th class="py-3 px-4 font-medium">Resolusi</th>
                <th class="py-3 px-4 font-medium">Durasi</th>
                <th class="py-3 px-4 font-medium">Terakhir diubah</th>
                <th class="py-3 px-4 font-medium text-right">Aksi</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-edge">
              <tr 
                v-for="project in projects" 
                :key="project.project_id"
                class="hover:bg-well/70 transition-colors"
              >
                <!-- Kolom 1: Nama Proyek & Inline Edit -->
                <td class="py-3 px-4 text-ink font-medium min-w-[240px]">
                  <template v-if="editingProjectId === project.project_id">
                    <div class="flex items-center gap-2" @click.stop>
                      <input 
                        ref="editInputRef"
                        v-model="editingProjectName"
                        type="text" 
                        class="h-[36px] px-2.5 bg-well border border-edge rounded-sm text-sm text-ink outline-none focus-visible:border-signal w-full"
                        @keydown.enter="saveInlineRename(project, $event)"
                        @keydown.esc="cancelInlineRename($event)"
                        :disabled="isSavingName"
                      />
                      <button 
                        type="button" 
                        @click="saveInlineRename(project, $event)"
                        :disabled="isSavingName"
                        class="h-[36px] px-3 bg-teal-tape text-ink text-xs rounded-sm border border-edge cursor-pointer whitespace-nowrap"
                      >
                        Simpan
                      </button>
                      <button 
                        type="button" 
                        @click="cancelInlineRename($event)"
                        :disabled="isSavingName"
                        class="h-[36px] px-2.5 bg-well text-mist hover:text-ink text-xs rounded-sm border border-edge cursor-pointer"
                      >
                        Batal
                      </button>
                    </div>
                  </template>
                  <template v-else>
                    <span 
                      @click="openWorkspace(project.project_id)"
                      class="hover:underline cursor-pointer block"
                    >
                      {{ project.project_name }}
                    </span>
                  </template>
                </td>

                <!-- Kolom 2: Resolusi -->
                <td class="py-3 px-4 text-mist font-mono text-sm whitespace-nowrap">
                  {{ formatResolution(project.resolution) }}
                </td>

                <!-- Kolom 3: Durasi (Barlow Semi Condensed tabular-nums) -->
                <td class="py-3 px-4 text-mist font-barlow tabular-nums text-base whitespace-nowrap">
                  {{ formatDuration(project.media_aroll?.[0]?.duration) }}
                </td>

                <!-- Kolom 4: Terakhir diubah -->
                <td class="py-3 px-4 text-mist font-barlow tabular-nums text-sm whitespace-nowrap">
                  {{ formatDate(project.updated_at || project.created_at) }}
                </td>

                <!-- Kolom 5: Aksi (Buka, Ubah nama, Hapus) -->
                <td class="py-3 px-4 text-right whitespace-nowrap">
                  <div class="flex items-center justify-end gap-2">
                    <!-- Buka -->
                    <button 
                      type="button"
                      @click="openWorkspace(project.project_id)"
                      class="h-[36px] px-3 bg-well hover:bg-edge text-ink text-xs font-medium rounded-sm border border-edge transition-colors cursor-pointer flex items-center gap-1.5"
                    >
                      <Play class="w-3.5 h-3.5" />
                      <span>Buka</span>
                    </button>

                    <!-- Ubah nama -->
                    <button 
                      type="button"
                      @click="startInlineRename(project, $event)"
                      class="h-[36px] px-3 bg-well hover:bg-edge text-mist hover:text-ink text-xs font-medium rounded-sm border border-edge transition-colors cursor-pointer flex items-center gap-1.5"
                    >
                      <Edit3 class="w-3.5 h-3.5" />
                      <span>Ubah nama</span>
                    </button>

                    <!-- Hapus -->
                    <button 
                      type="button"
                      @click="handleDeleteProject(project.project_id, $event)" 
                      class="h-[36px] px-2.5 bg-well hover:bg-edge text-mist hover:text-signal text-xs rounded-sm border border-edge transition-colors cursor-pointer flex items-center justify-center"
                      title="Hapus proyek"
                      aria-label="Hapus proyek"
                    >
                      <Trash2 class="w-4 h-4" />
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

    </div>

    <!-- ============================================== -->
    <!-- MODAL BUAT PROYEK                              -->
    <!-- ============================================== -->
    <div 
      v-if="showCreateModal" 
      class="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-project-title"
    >
      <div class="bg-bay border border-edge rounded-sm w-full max-w-md p-6 text-ink">
        <div class="flex items-center justify-between pb-4 border-b border-edge mb-5">
          <h2 id="create-project-title" class="text-xl font-semibold font-barlow text-ink">Buat proyek</h2>
          <button 
            type="button" 
            @click="showCreateModal = false"
            class="h-[44px] w-[44px] flex items-center justify-center text-mist hover:text-ink cursor-pointer rounded-sm"
            aria-label="Tutup"
          >
            <X class="w-5 h-5" />
          </button>
        </div>

        <form @submit.prevent="handleCreateProject" class="space-y-5 text-sm">
          <div>
            <label for="proj-name-input" class="block text-mist text-sm font-medium mb-2">Nama proyek</label>
            <input 
              id="proj-name-input"
              v-model="newProjectName"
              type="text" 
              required 
              placeholder="Contoh: Liputan Alam Semesta"
              class="w-full h-[44px] bg-well border border-edge rounded-sm px-3.5 text-ink text-base outline-none focus-visible:border-signal" 
            />
          </div>

          <div>
            <label class="block text-mist text-sm font-medium mb-2">Rasio & resolusi</label>
            <div class="grid grid-cols-3 gap-3">
              <label 
                class="p-3 border rounded-sm cursor-pointer flex flex-col items-center text-center transition-colors"
                :class="selectedResolution === '1080p' ? 'border-teal-tape bg-well text-ink ring-1 ring-teal-tape' : 'border-edge bg-bay text-mist hover:text-ink'"
              >
                <input type="radio" v-model="selectedResolution" value="1080p" class="hidden" />
                <span class="font-barlow font-bold text-base">16:9</span>
                <span class="text-xs font-mono tabular-nums opacity-80 mt-1">1920×1080</span>
                <span class="text-xs mt-1">Horizontal</span>
              </label>

              <label 
                class="p-3 border rounded-sm cursor-pointer flex flex-col items-center text-center transition-colors"
                :class="selectedResolution === '720p' ? 'border-teal-tape bg-well text-ink' : 'border-edge bg-bay text-mist hover:text-ink'"
              >
                <input type="radio" v-model="selectedResolution" value="720p" class="hidden" />
                <span class="font-barlow font-bold text-base">9:16</span>
                <span class="text-xs font-mono tabular-nums opacity-80 mt-1">1080×1920</span>
                <span class="text-xs mt-1">Vertikal</span>
              </label>

              <label 
                class="p-3 border rounded-sm cursor-pointer flex flex-col items-center text-center transition-colors"
                :class="selectedResolution === '1:1' ? 'border-teal-tape bg-well text-ink' : 'border-edge bg-bay text-mist hover:text-ink'"
              >
                <input type="radio" v-model="selectedResolution" value="1:1" class="hidden" />
                <span class="font-barlow font-bold text-base">1:1</span>
                <span class="text-xs font-mono tabular-nums opacity-80 mt-1">1080×1080</span>
                <span class="text-xs mt-1">Persegi</span>
              </label>
            </div>
          </div>

          <div class="flex gap-3 pt-4 border-t border-edge">
            <button 
              type="button" 
              @click="showCreateModal = false"
              class="flex-1 h-[44px] bg-well hover:bg-edge text-mist hover:text-ink rounded-sm border border-edge transition-colors cursor-pointer text-base"
            >
              Batal
            </button>
            <button 
              type="submit" 
              :disabled="isCreating"
              class="flex-1 h-[44px] bg-teal-tape hover:brightness-110 text-ink rounded-sm border border-edge transition-colors font-medium cursor-pointer disabled:opacity-50 text-base"
            >
              {{ isCreating ? 'Membuat proyek...' : 'Buat proyek' }}
            </button>
          </div>
        </form>
      </div>
    </div>

    <!-- ============================================== -->
    <!-- MODAL TAMBAHKAN KE PROYEK                      -->
    <!-- ============================================== -->
    <div 
      v-if="showAddToProjectModal" 
      class="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-broll-title"
    >
      <div class="bg-bay border border-edge rounded-sm w-full max-w-md p-6 text-ink">
        <div class="flex items-center justify-between pb-4 border-b border-edge mb-4">
          <h2 id="add-broll-title" class="text-xl font-semibold font-barlow text-ink">Tambahkan ke proyek</h2>
          <button 
            type="button" 
            @click="showAddToProjectModal = false"
            class="h-[44px] w-[44px] flex items-center justify-center text-mist hover:text-ink cursor-pointer rounded-sm"
            aria-label="Tutup"
          >
            <X class="w-5 h-5" />
          </button>
        </div>
        <p class="text-sm text-mist mb-4 truncate font-medium">{{ selectedSearchResult?.title }}</p>

        <form @submit.prevent="handleExecuteAddToProject" class="space-y-4 text-sm">
          <div>
            <label for="target-project-select" class="block text-mist text-sm font-medium mb-2">Pilih proyek target</label>
            <select 
              id="target-project-select"
              v-model="targetProjectId"
              required 
              class="w-full h-[44px] bg-well border border-edge rounded-sm px-3.5 text-ink outline-none cursor-pointer focus-visible:border-signal"
            >
              <option v-for="p in projects" :key="p.project_id" :value="String(p.project_id)">
                {{ p.project_name }} ({{ formatResolution(p.resolution) }})
              </option>
            </select>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <div>
              <label for="pos-start-input" class="block text-mist text-sm font-medium mb-2">Mulai (detik)</label>
              <input 
                id="pos-start-input"
                v-model.number="targetStartPos"
                type="number" 
                step="0.5" 
                min="0"
                required
                class="w-full h-[44px] bg-well border border-edge rounded-sm px-3 text-ink font-barlow tabular-nums outline-none focus-visible:border-signal text-base" 
              />
            </div>
            <div>
              <label for="pos-end-input" class="block text-mist text-sm font-medium mb-2">Selesai (detik)</label>
              <input 
                id="pos-end-input"
                v-model.number="targetEndPos"
                type="number" 
                step="0.5" 
                min="0.1"
                required
                class="w-full h-[44px] bg-well border border-edge rounded-sm px-3 text-ink font-barlow tabular-nums outline-none focus-visible:border-signal text-base" 
              />
            </div>
          </div>

          <div class="flex gap-3 pt-4 border-t border-edge">
            <button 
              type="button" 
              @click="showAddToProjectModal = false"
              class="flex-1 h-[44px] bg-well hover:bg-edge text-mist hover:text-ink rounded-sm border border-edge transition-colors cursor-pointer text-base"
            >
              Batal
            </button>
            <button 
              type="submit" 
              :disabled="isAddingToProject"
              class="flex-1 h-[44px] bg-teal-tape hover:brightness-110 text-ink rounded-sm border border-edge transition-colors font-medium cursor-pointer disabled:opacity-50 text-base"
            >
              {{ isAddingToProject ? 'Menambahkan...' : 'Tambahkan klip' }}
            </button>
          </div>
        </form>
      </div>
    </div>

  </div>
</template>
