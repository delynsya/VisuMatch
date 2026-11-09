<script setup>
import { ref, onMounted } from 'vue'
import { 
  FolderArchive, 
  Key, 
  Plus, 
  Trash2, 
  Check, 
  X, 
  Eye, 
  EyeOff, 
  RefreshCw, 
  Film
} from 'lucide-vue-next'
import { api } from '../api'
import { showToast } from '../toast'

// State Navigasi Tab
const activeTab = ref('assets') // 'assets' atau 'api'

// ==========================================
// ASET INTERNAL
// ==========================================
const internalAssets = ref([])
const isLoadingAssets = ref(true)

// Upload Modal & State
const showUploadModal = ref(false)
const uploadFile = ref(null)
const uploadTitle = ref('')
const uploadDescription = ref('')
const uploadTags = ref('')
const isUploading = ref(false)

// Edit In-Place untuk Tag Aset
const inlineEditingAssetId = ref(null)
const inlineTagValue = ref('')
const isSavingInlineTag = ref(false)

const loadAssets = async () => {
  isLoadingAssets.value = true
  try {
    const res = await api.getAdminAssets()
    internalAssets.value = res.assets || []
  } catch (err) {
    // Handled in apiRequest
  } finally {
    isLoadingAssets.value = false
  }
}

const handleFileSelect = (e) => {
  uploadFile.value = e.target.files?.[0] || null
}

const handleUploadAsset = async () => {
  if (!uploadFile.value) {
    showToast('Pilih berkas video atau audio terlebih dahulu', 'info')
    return
  }
  if (!uploadTitle.value.trim()) {
    showToast('Judul aset wajib diisi', 'info')
    return
  }

  isUploading.value = true
  try {
    const formData = new FormData()
    formData.append('file', uploadFile.value)
    formData.append('title', uploadTitle.value.trim())
    formData.append('description', uploadDescription.value.trim())
    formData.append('tags', uploadTags.value.trim())

    await api.createAdminAsset(formData)
    showToast('Aset internal diunggah', 'success')
    showUploadModal.value = false
    uploadFile.value = null
    uploadTitle.value = ''
    uploadDescription.value = ''
    uploadTags.value = ''
    await loadAssets()
  } catch (err) {
    // Handled
  } finally {
    isUploading.value = false
  }
}

// Mulai edit tag di tempat
const startInlineEdit = (asset) => {
  inlineEditingAssetId.value = asset.asset_id
  inlineTagValue.value = asset.tags || ''
}

const cancelInlineEdit = () => {
  inlineEditingAssetId.value = null
  inlineTagValue.value = ''
}

const saveInlineTag = async (assetId) => {
  isSavingInlineTag.value = true
  try {
    await api.updateAdminAsset(assetId, {
      tags: inlineTagValue.value.trim(),
    })
    showToast('Tag aset diperbarui', 'success')
    inlineEditingAssetId.value = null
    await loadAssets()
  } catch (err) {
    // Handled
  } finally {
    isSavingInlineTag.value = false
  }
}

const handleDeleteAsset = async (asset) => {
  if (!window.confirm(`Hapus aset "${asset.title}" secara permanen?`)) return
  try {
    await api.deleteAdminAsset(asset.asset_id)
    showToast('Aset dihapus', 'success')
    await loadAssets()
  } catch (err) {
    // Pesan error 409 khusus ditulis jelas sesuai aturan
    if (err?.status === 409 || err?.data?.error?.code === 'ASSET_IN_USE') {
      const count = err?.data?.error?.timelines_count || 'beberapa'
      showToast(`Aset tidak dapat dihapus karena sedang dipakai di ${count} timeline proyek. Hapus klip dari timeline terkait terlebih dahulu.`, 'error')
    }
  }
}

// ==========================================
// KONFIGURASI KUNCI API
// ==========================================
const apiKeysList = ref([])
const isLoadingApiKeys = ref(true)

const newApiKeyPexels = ref('')
const newApiKeyPixabay = ref('')
const isSavingKey = ref(false)

// State penyamaran kunci API per baris (config_id -> boolean)
const revealedKeys = ref({})

const toggleRevealKey = (id) => {
  revealedKeys.value[id] = !revealedKeys.value[id]
}

const maskApiKey = (key, isRevealed) => {
  if (!key) return '-'
  if (isRevealed) return key
  if (key.length <= 8) return '••••••••'
  return key.substring(0, 4) + '••••••••' + key.substring(key.length - 4)
}

const loadApiKeys = async () => {
  isLoadingApiKeys.value = true
  try {
    const res = await api.getAdminApiKeys()
    apiKeysList.value = res.api_keys || []
  } catch (err) {
    // Handled
  } finally {
    isLoadingApiKeys.value = false
  }
}

const handleSaveAPI = async (provider) => {
  const keyToSave = (provider === 'pexels' ? newApiKeyPexels.value : newApiKeyPixabay.value).trim()
  if (!keyToSave) {
    showToast(`Masukkan kunci API ${provider}`, 'info')
    return
  }

  isSavingKey.value = true
  try {
    await api.createAdminApiKey({
      provider_name: provider.toLowerCase(),
      api_key: keyToSave,
      is_active: true,
    })
    showToast(`Kunci API ${provider.toUpperCase()} disimpan`, 'success')
    if (provider === 'pexels') newApiKeyPexels.value = ''
    if (provider === 'pixabay') newApiKeyPixabay.value = ''
    await loadApiKeys()
  } catch (err) {
    // Handled
  } finally {
    isSavingKey.value = false
  }
}

const formatDate = (dateString) => {
  if (!dateString) return '-'
  return new Date(dateString).toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  })
}

onMounted(() => {
  loadAssets()
  loadApiKeys()
})
</script>

<template>
  <div class="w-full max-w-7xl mx-auto px-6 py-10 min-h-[calc(100vh-72px)] flex flex-col font-sans text-sm text-ink select-none">
    
    <!-- Header Admin Faktual -->
    <header class="mb-8 pb-5 border-b border-edge flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
      <div>
        <h1 class="text-3xl font-semibold font-barlow text-ink tracking-tight">Panel administrator</h1>
        <p class="text-base text-mist mt-1">Kelola basis data aset internal studio dan kunci API pihak ketiga.</p>
      </div>

      <button 
        v-if="activeTab === 'assets'"
        type="button"
        @click="showUploadModal = true"
        class="h-[44px] px-5 bg-teal-tape hover:brightness-110 text-ink rounded-sm border border-edge transition-colors flex items-center gap-2 font-medium cursor-pointer text-sm"
      >
        <Plus class="w-4 h-4" />
        <span>Unggah aset</span>
      </button>
    </header>

    <!-- Bilah Tab (Tinggi 48px) -->
    <nav aria-label="Tab panel admin" class="flex border-b border-edge mb-8">
      <button 
        type="button"
        @click="activeTab = 'assets'" 
        class="h-[48px] px-6 border-b-2 font-medium transition-colors cursor-pointer flex items-center gap-2.5 text-base"
        :class="activeTab === 'assets' ? 'border-teal-tape text-ink font-semibold' : 'border-transparent text-mist hover:text-ink'"
      >
        <FolderArchive class="w-4 h-4" />
        <span>Aset internal</span>
        <span class="bg-well px-2 py-0.5 rounded-[2px] font-barlow tabular-nums text-xs text-mist border border-edge">
          {{ internalAssets.length }}
        </span>
      </button>

      <button 
        type="button"
        @click="activeTab = 'api'" 
        class="h-[48px] px-6 border-b-2 font-medium transition-colors cursor-pointer flex items-center gap-2.5 text-base"
        :class="activeTab === 'api' ? 'border-teal-tape text-ink font-semibold' : 'border-transparent text-mist hover:text-ink'"
      >
        <Key class="w-4 h-4" />
        <span>Kunci API</span>
        <span class="bg-well px-2 py-0.5 rounded-[2px] font-barlow tabular-nums text-xs text-mist border border-edge">
          {{ apiKeysList.length }}
        </span>
      </button>
    </nav>

    <!-- ================================================================= -->
    <!-- TAB 1: TABEL ASET INTERNAL DENGAN EDIT DI TEMPAT                  -->
    <!-- ================================================================= -->
    <section v-if="activeTab === 'assets'" class="flex-1 flex flex-col">
      
      <div v-if="isLoadingAssets" class="py-20 text-center text-sm text-mist font-mono">
        Memuat katalog aset internal studio...
      </div>

      <div v-else class="bg-bay border border-edge rounded-sm overflow-hidden">
        <div class="overflow-x-auto">
          <table class="w-full text-left border-collapse text-sm">
            <thead class="bg-well border-b border-edge text-mist font-mono uppercase text-xs">
              <tr>
                <th scope="col" class="py-3 px-4">Judul media</th>
                <th scope="col" class="py-3 px-4">Tag (klik untuk edit di tempat)</th>
                <th scope="col" class="py-3 px-4">Lokasi berkas</th>
                <th scope="col" class="py-3 px-4">Tanggal unggah</th>
                <th scope="col" class="py-3 px-4 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-edge">
              <tr 
                v-for="asset in internalAssets" 
                :key="asset.asset_id"
                class="hover:bg-well/50 transition-colors"
              >
                <!-- Judul -->
                <td class="py-3 px-4">
                  <div class="flex items-center gap-3">
                    <Film class="w-4 h-4 text-moss shrink-0" />
                    <div>
                      <span class="font-medium text-ink block truncate max-w-[240px]" :title="asset.title">
                        {{ asset.title }}
                      </span>
                      <span class="text-xs text-mist truncate max-w-[240px] block" :title="asset.description">
                        {{ asset.description || 'Tanpa keterangan' }}
                      </span>
                    </div>
                  </div>
                </td>

                <!-- Tag (Bisa diedit di tempat / in-place) -->
                <td class="py-3 px-4">
                  <!-- Mode Edit di Tempat -->
                  <div v-if="inlineEditingAssetId === asset.asset_id" class="flex items-center gap-2">
                    <input 
                      v-model="inlineTagValue"
                      @keyup.enter="saveInlineTag(asset.asset_id)"
                      @keyup.esc="cancelInlineEdit"
                      type="text"
                      placeholder="alam, kabut, danau..."
                      class="h-[36px] bg-well border border-edge rounded-sm px-2.5 text-xs text-ink outline-none focus-visible:border-signal w-56 font-mono"
                      autoFocus
                    />
                    <button 
                      type="button" 
                      @click="saveInlineTag(asset.asset_id)"
                      :disabled="isSavingInlineTag"
                      class="h-[36px] px-2.5 bg-teal-tape text-ink rounded-sm hover:brightness-110 cursor-pointer disabled:opacity-50 flex items-center justify-center"
                      title="Simpan perubahan tag"
                      aria-label="Simpan perubahan tag"
                    >
                      <Check class="w-3.5 h-3.5" />
                    </button>
                    <button 
                      type="button" 
                      @click="cancelInlineEdit"
                      class="h-[36px] px-2.5 bg-well text-mist hover:text-ink rounded-sm border border-edge cursor-pointer flex items-center justify-center"
                      title="Batal edit"
                      aria-label="Batal edit"
                    >
                      <X class="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <!-- Mode Tampilan Normal (Klik untuk mengedit) -->
                  <div 
                    v-else
                    @click="startInlineEdit(asset)"
                    class="cursor-pointer group flex items-center gap-2 py-1"
                    title="Klik untuk mengubah tag"
                  >
                    <div class="flex flex-wrap gap-1.5" v-if="asset.tags">
                      <span 
                        v-for="tag in asset.tags.split(',')" 
                        :key="tag" 
                        class="bg-well border border-edge px-2 py-0.5 rounded-[2px] text-xs text-mist group-hover:border-mist transition-colors"
                      >
                        {{ tag.trim() }}
                      </span>
                    </div>
                    <span v-else class="text-mist/60 italic text-xs group-hover:text-mist">
                      (tanpa tag - klik untuk mengisi)
                    </span>
                  </div>
                </td>

                <!-- Lokasi Berkas -->
                <td class="py-3 px-4 font-mono text-xs text-mist truncate max-w-[160px]" :title="asset.file_path">
                  {{ asset.file_path }}
                </td>

                <!-- Tanggal -->
                <td class="py-3 px-4 font-barlow tabular-nums text-mist text-sm whitespace-nowrap">
                  {{ formatDate(asset.created_at) }}
                </td>

                <!-- Aksi -->
                <td class="py-3 px-4 text-right whitespace-nowrap">
                  <button 
                    type="button"
                    @click="handleDeleteAsset(asset)"
                    class="h-[36px] w-[36px] inline-flex items-center justify-center text-mist hover:text-signal rounded-sm border border-edge bg-well hover:bg-edge transition-colors cursor-pointer"
                    title="Hapus aset"
                    aria-label="Hapus aset"
                  >
                    <Trash2 class="w-4 h-4" />
                  </button>
                </td>
              </tr>

              <tr v-if="internalAssets.length === 0">
                <td colspan="5" class="py-16 text-center text-mist">
                  Belum ada berkas aset internal. Klik tombol "Unggah aset" di atas untuk menambahkan media baru.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- ================================================================= -->
    <!-- TAB 2: TABEL & FORM KUNCI API (PADAT & TERSAMAR)                 -->
    <!-- ================================================================= -->
    <section v-if="activeTab === 'api'" class="flex-1 space-y-8">
      
      <!-- Tabel Kunci API Tersimpan -->
      <div class="space-y-3">
        <div class="flex items-center justify-between">
          <span class="font-mono text-mist uppercase text-xs">Kunci API Terdaftar</span>
          <button 
            type="button"
            @click="loadApiKeys" 
            class="h-[36px] px-3 bg-well hover:bg-edge text-mist hover:text-ink rounded-sm border border-edge cursor-pointer text-xs flex items-center gap-1.5 transition-colors"
            title="Segarkan kunci API"
          >
            <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': isLoadingApiKeys }" />
            <span>Segarkan</span>
          </button>
        </div>

        <div v-if="isLoadingApiKeys" class="py-12 text-center text-sm text-mist font-mono">
          Memeriksa status kunci API...
        </div>

        <div v-else class="bg-bay border border-edge rounded-sm overflow-hidden">
          <table class="w-full text-left border-collapse text-sm">
            <thead class="bg-well border-b border-edge text-mist font-mono uppercase text-xs">
              <tr>
                <th scope="col" class="py-3 px-4">Penyedia</th>
                <th scope="col" class="py-3 px-4">Nilai kunci API (tersamar)</th>
                <th scope="col" class="py-3 px-4">Status</th>
                <th scope="col" class="py-3 px-4 text-right">Visibilitas</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-edge">
              <tr 
                v-for="k in apiKeysList" 
                :key="k.config_id"
                class="hover:bg-well/50 transition-colors"
              >
                <!-- Provider -->
                <td class="py-3 px-4 font-semibold uppercase text-ink font-mono text-sm">
                  {{ k.provider_name }}
                </td>

                <!-- Nilai Kunci Tersamar -->
                <td class="py-3 px-4 font-mono text-sm text-ink tracking-wide">
                  <span>{{ maskApiKey(k.api_key, revealedKeys[k.config_id]) }}</span>
                </td>

                <!-- Status Aktif / Nonaktif -->
                <td class="py-3 px-4">
                  <span 
                    class="px-2 py-0.5 rounded-[2px] text-xs font-mono uppercase"
                    :class="k.is_active ? 'bg-moss/20 text-moss border border-moss/40' : 'bg-well text-mist border border-edge'"
                  >
                    {{ k.is_active ? 'Aktif' : 'Nonaktif' }}
                  </span>
                </td>

                <!-- Tombol Buka / Tutup Samaran -->
                <td class="py-3 px-4 text-right">
                  <button 
                    type="button"
                    @click="toggleRevealKey(k.config_id)"
                    class="h-[36px] px-2.5 bg-well hover:bg-edge text-mist hover:text-ink rounded-sm border border-edge transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5 text-xs"
                    :title="revealedKeys[k.config_id] ? 'Samarkan kunci' : 'Perlihatkan kunci'"
                    aria-label="Alihkan visibilitas kunci"
                  >
                    <EyeOff v-if="revealedKeys[k.config_id]" class="w-3.5 h-3.5 inline" />
                    <Eye v-else class="w-3.5 h-3.5 inline" />
                    <span>{{ revealedKeys[k.config_id] ? 'Tutup' : 'Lihat' }}</span>
                  </button>
                </td>
              </tr>

              <tr v-if="apiKeysList.length === 0">
                <td colspan="4" class="py-12 text-center text-mist">
                  Belum ada kunci API terdaftar. Masukkan kunci API penyedia di formulir bawah.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Formulir Penambahan Kunci API Padat -->
      <div class="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
        
        <!-- Pexels -->
        <div class="bg-bay border border-edge rounded-sm p-5 space-y-4">
          <div class="flex items-center justify-between border-b border-edge pb-3">
            <div>
              <span class="font-bold font-barlow text-base text-ink block">Pexels Video</span>
              <span class="text-xs text-mist">Penyedia video stok eksternal utama</span>
            </div>
            <span class="bg-well text-teal-tape text-xs font-mono px-2 py-0.5 rounded-[2px] border border-edge">
              Utama
            </span>
          </div>

          <div class="space-y-3">
            <label for="pexels-key-input" class="block text-mist text-xs font-medium">Kunci API Baru</label>
            <input 
              id="pexels-key-input"
              v-model="newApiKeyPexels" 
              type="password" 
              placeholder="Masukkan kunci API Pexels..." 
              class="w-full h-[44px] px-3 bg-well border border-edge rounded-sm text-ink text-sm font-mono outline-none focus-visible:border-signal"
            />
            <button 
              type="button"
              @click="handleSaveAPI('pexels')" 
              :disabled="isSavingKey"
              class="w-full h-[44px] bg-well hover:bg-edge text-ink rounded-sm border border-edge transition-colors font-medium text-sm cursor-pointer disabled:opacity-50 flex items-center justify-center"
            >
              {{ isSavingKey ? 'Menyimpan...' : 'Simpan kunci Pexels' }}
            </button>
          </div>
        </div>

        <!-- Pixabay -->
        <div class="bg-bay border border-edge rounded-sm p-5 space-y-4">
          <div class="flex items-center justify-between border-b border-edge pb-3">
            <div>
              <span class="font-bold font-barlow text-base text-ink block">Pixabay Video</span>
              <span class="text-xs text-mist">Penyedia video stok cadangan</span>
            </div>
            <span class="bg-well text-ochre text-xs font-mono px-2 py-0.5 rounded-[2px] border border-edge">
              Cadangan
            </span>
          </div>

          <div class="space-y-3">
            <label for="pixabay-key-input" class="block text-mist text-xs font-medium">Kunci API Baru</label>
            <input 
              id="pixabay-key-input"
              v-model="newApiKeyPixabay" 
              type="password" 
              placeholder="Masukkan kunci API Pixabay..." 
              class="w-full h-[44px] px-3 bg-well border border-edge rounded-sm text-ink text-sm font-mono outline-none focus-visible:border-signal"
            />
            <button 
              type="button"
              @click="handleSaveAPI('pixabay')" 
              :disabled="isSavingKey"
              class="w-full h-[44px] bg-well hover:bg-edge text-ink rounded-sm border border-edge transition-colors font-medium text-sm cursor-pointer disabled:opacity-50 flex items-center justify-center"
            >
              {{ isSavingKey ? 'Menyimpan...' : 'Simpan kunci Pixabay' }}
            </button>
          </div>
        </div>

      </div>

    </section>

    <!-- ================================================================= -->
    <!-- MODAL UNGGAH ASET INTERNAL                                        -->
    <!-- ================================================================= -->
    <div 
      v-if="showUploadModal" 
      class="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-asset-title"
    >
      <div class="bg-bay border border-edge rounded-sm w-full max-w-md p-6 text-ink">
        <div class="flex items-center justify-between pb-4 border-b border-edge mb-5">
          <h2 id="upload-asset-title" class="text-xl font-semibold font-barlow text-ink">Unggah aset internal</h2>
          <button 
            type="button" 
            @click="showUploadModal = false"
            class="h-[44px] w-[44px] flex items-center justify-center text-mist hover:text-ink cursor-pointer rounded-sm"
            aria-label="Tutup"
          >
            <X class="w-5 h-5" />
          </button>
        </div>
        
        <form @submit.prevent="handleUploadAsset" class="space-y-4 text-sm">
          <div>
            <label for="upload-file-input" class="block text-mist text-xs font-medium mb-1.5">Berkas video atau audio *</label>
            <input 
              id="upload-file-input"
              type="file" 
              @change="handleFileSelect" 
              accept="video/*,audio/*"
              required 
              class="w-full bg-well border border-edge rounded-sm p-2 text-ink text-xs cursor-pointer" 
            />
          </div>

          <div>
            <label for="upload-title-input" class="block text-mist text-xs font-medium mb-1.5">Judul aset *</label>
            <input 
              id="upload-title-input"
              v-model="uploadTitle" 
              type="text" 
              required 
              placeholder="Contoh: Danau Toba Kabut Pagi"
              class="w-full h-[40px] bg-well border border-edge rounded-sm px-3 text-ink outline-none focus-visible:border-signal text-sm" 
            />
          </div>

          <div>
            <label for="upload-desc-input" class="block text-mist text-xs font-medium mb-1.5">Keterangan isi</label>
            <textarea 
              id="upload-desc-input"
              v-model="uploadDescription" 
              placeholder="Keterangan singkat materi visual..."
              class="w-full bg-well border border-edge rounded-sm px-3 py-2 text-ink outline-none focus-visible:border-signal h-20 resize-none text-sm" 
            ></textarea>
          </div>

          <div>
            <label for="upload-tags-input" class="block text-mist text-xs font-medium mb-1.5">Tag (pisahkan dengan koma)</label>
            <input 
              id="upload-tags-input"
              v-model="uploadTags" 
              type="text" 
              placeholder="alam, kabut, danau, pagi"
              class="w-full h-[40px] bg-well border border-edge rounded-sm px-3 text-ink outline-none focus-visible:border-signal font-mono text-xs" 
            />
          </div>

          <div class="flex gap-3 pt-4 border-t border-edge">
            <button 
              type="button" 
              @click="showUploadModal = false"
              class="flex-1 h-[44px] bg-well hover:bg-edge text-mist hover:text-ink rounded-sm border border-edge transition-colors cursor-pointer text-sm"
            >
              Batal
            </button>
            <button 
              type="submit" 
              :disabled="isUploading"
              class="flex-1 h-[44px] bg-teal-tape hover:brightness-110 text-ink rounded-sm border border-edge transition-colors font-medium cursor-pointer disabled:opacity-50 text-sm"
            >
              {{ isUploading ? 'Mengunggah...' : 'Unggah aset' }}
            </button>
          </div>
        </form>
      </div>
    </div>

  </div>
</template>
