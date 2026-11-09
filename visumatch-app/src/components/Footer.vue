<script setup>
import { ref } from 'vue'
import { RouterLink } from 'vue-router'
import { X } from 'lucide-vue-next'
import { useAuth } from '../stores/auth'
import { backdrops } from '../data/backdrops'

const auth = useAuth()
const showCreditsModal = ref(false)
</script>

<template>
  <footer class="bg-bay border-t border-edge text-mist select-none py-12">
    <div class="max-w-7xl mx-auto px-6">
      
      <!-- Tata letak 3 kolom lapang -->
      <div class="grid grid-cols-1 md:grid-cols-3 gap-8 mb-10 text-base">
        
        <!-- Kolom 1: Nama dan satu kalimat deskripsi produk -->
        <div class="space-y-3">
          <div class="text-ink font-semibold text-lg">VisuMatch</div>
          <p class="text-mist text-base leading-relaxed max-w-sm">
            Perangkat penyusunan klip B-Roll otomatis berbasis transkrip audio untuk editor video profesional.
          </p>
        </div>

        <!-- Kolom 2: Tautan navigasi sesuai peran -->
        <div class="space-y-3">
          <div class="text-ink font-medium text-base">Navigasi</div>
          <nav class="flex flex-col gap-2.5 text-base">
            <template v-if="auth.isAuthenticated.value">
              <template v-if="auth.isAdmin.value">
                <RouterLink to="/admin" class="hover:text-ink transition-colors w-fit">
                  Panel Admin
                </RouterLink>
              </template>
              <template v-else>
                <RouterLink to="/dashboard" class="hover:text-ink transition-colors w-fit">
                  Dashboard Proyek
                </RouterLink>
              </template>
            </template>
            <template v-else>
              <RouterLink to="/" class="hover:text-ink transition-colors w-fit">
                Beranda
              </RouterLink>
              <RouterLink to="/login" class="hover:text-ink transition-colors w-fit">
                Masuk ke Akun
              </RouterLink>
              <RouterLink to="/register" class="hover:text-ink transition-colors w-fit">
                Pendaftaran Akun
              </RouterLink>
            </template>
          </nav>
        </div>

        <!-- Kolom 3: Kredit media & Hak Cipta -->
        <div class="space-y-3">
          <div class="text-ink font-medium text-base">Aset & Dokumentasi</div>
          <div class="flex flex-col gap-2.5 text-base">
            <button
              type="button"
              @click="showCreditsModal = true"
              class="hover:text-ink transition-colors text-left cursor-pointer w-fit"
            >
              Kredit media
            </button>
            <span class="text-mist">Versi rilis 1.0</span>
          </div>
        </div>

      </div>

      <!-- Garis pemisah tipis dan baris hak cipta -->
      <div class="pt-6 border-t border-edge flex flex-col sm:flex-row items-center justify-between gap-4 text-sm text-mist">
        <span>© 2026 VisuMatch. Seluruh hak cipta dilindungi undang-undang.</span>
        <span class="font-mono tabular-nums text-xs text-mist">Sistem terkonfigurasi untuk standar WCAG AA</span>
      </div>

    </div>
  </footer>

  <!-- Modal Kredit Media -->
  <div 
    v-if="showCreditsModal" 
    class="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
    role="dialog"
    aria-modal="true"
    aria-labelledby="credits-title"
  >
    <div class="bg-bay border border-edge rounded-sm w-full max-w-lg p-6 text-ink">
      <div class="flex items-center justify-between pb-4 border-b border-edge mb-4">
        <h2 id="credits-title" class="text-xl font-medium text-ink">Kredit Media</h2>
        <button 
          type="button"
          @click="showCreditsModal = false" 
          class="h-[44px] w-[44px] flex items-center justify-center text-mist hover:text-ink cursor-pointer rounded-sm"
          aria-label="Tutup modal"
        >
          <X :size="20" />
        </button>
      </div>

      <div class="space-y-4 mb-6">
        <p class="text-base text-mist leading-relaxed">
          Daftar berkas latar belakang yang digunakan dalam aplikasi:
        </p>

        <div v-if="backdrops && backdrops.length > 0" class="border border-edge rounded-sm divide-y divide-edge text-sm">
          <div 
            v-for="(item, index) in backdrops" 
            :key="index"
            class="p-3 flex items-center justify-between gap-4"
          >
            <div>
              <div class="font-medium text-ink">{{ item.judul || 'Latar Belakang ' + (index + 1) }}</div>
              <div class="text-xs text-mist font-mono">{{ item.video || item.poster }}</div>
            </div>
            <div class="text-xs text-mist text-right">{{ item.sumber || 'Koleksi Lokal' }}</div>
          </div>
        </div>

        <div v-else class="p-4 bg-well border border-edge rounded-sm text-sm text-mist">
          Belum ada berkas media khusus di folder <code class="text-ink font-mono">public/backdrops/</code>. Antarmuka menggunakan latar standar bertekstur warna well polos.
        </div>
      </div>

      <div class="flex justify-end">
        <button 
          type="button"
          @click="showCreditsModal = false" 
          class="h-[44px] px-5 bg-well hover:bg-edge text-ink text-base rounded-sm border border-edge cursor-pointer"
        >
          Tutup
        </button>
      </div>
    </div>
  </div>
</template>
