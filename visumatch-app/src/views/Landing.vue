<script setup>
import { RouterLink } from 'vue-router'
import BackdropMedia from '../components/BackdropMedia.vue'
</script>

<template>
  <div class="min-h-[calc(100vh-72px)] flex flex-col bg-well text-ink font-sans">
    
    <!-- ================================================================= -->
    <!-- BAGIAN 1: HERO SECTION DENGAN LATAR PENUH BACKDROPMEDIA           -->
    <!-- ================================================================= -->
    <section class="relative w-full border-b border-edge">
      <BackdropMedia className="py-20 md:py-28 lg:py-36 px-6">
        <div class="max-w-5xl mx-auto flex flex-col items-start gap-8">
          
          <div class="space-y-4 max-w-3xl">
            <!-- Judul faktual 56 sampai 80px (clamp) tanpa label berjarak/nomor -->
            <h1 class="text-4xl sm:text-5xl lg:text-6xl font-bold font-barlow text-ink leading-tight tracking-tight">
              Narasi masuk, B-Roll tersusun di timeline
            </h1>
            
            <!-- Satu kalimat penjelas 20 sampai 22px -->
            <p class="text-xl sm:text-2xl text-mist leading-relaxed font-normal">
              VisuMatch mentranskrip rekaman suara, mengekstraksi kata kunci kontekstual, lalu menempatkan klip video pendukung langsung ke track V2 sesuai ritme narasi.
            </p>
          </div>

          <!-- Dua tombol besar minimal tinggi 44px tanpa panah, tanpa emoji -->
          <div class="flex flex-wrap items-center gap-4 pt-2">
            <RouterLink 
              to="/login"
              class="h-[48px] px-8 bg-teal-tape hover:brightness-110 text-ink rounded-sm border border-edge font-medium transition-colors text-base flex items-center justify-center cursor-pointer"
            >
              Masuk
            </RouterLink>

            <RouterLink 
              to="/register"
              class="h-[48px] px-8 bg-well hover:bg-edge text-ink rounded-sm border border-edge font-medium transition-colors text-base flex items-center justify-center cursor-pointer"
            >
              Daftar
            </RouterLink>
          </div>

        </div>
      </BackdropMedia>
    </section>

    <!-- ================================================================= -->
    <!-- BAGIAN 2: ILUSTRASI TIMELINE MINI YANG STATIS (TANPA ANIMASI)    -->
    <!-- ================================================================= -->
    <section class="max-w-5xl mx-auto w-full px-6 py-16">
      <div class="space-y-6">
        
        <div>
          <h2 class="text-2xl font-semibold font-barlow text-ink tracking-tight mb-2">
            Struktur Penataan Otomatis
          </h2>
          <p class="text-base text-mist">
            Gambaran bagaimana potongan narasi audio dipetakan ke track timeline editing:
          </p>
        </div>

        <!-- Panel Ilustrasi Timeline Mini Statis -->
        <div class="bg-bay border border-edge rounded-sm p-6 space-y-6 select-none">
          
          <!-- Header Pengenal Format & Timecode Statis -->
          <div class="flex items-center justify-between border-b border-edge pb-4 text-sm">
            <span class="font-mono text-ink text-sm uppercase">Pratinjau Sinkronisasi Track</span>
            <div class="font-barlow font-bold text-base text-ink tabular-nums bg-well px-3 py-1 rounded-sm border border-edge">
              00:00:10:00
            </div>
          </div>

          <!-- Kotak Transkrip A-Roll Contoh dengan Kata Kunci Tersorot Statis -->
          <div class="bg-well border border-edge rounded-sm p-4 space-y-2">
            <div class="flex items-center justify-between text-xs font-mono text-mist uppercase">
              <span>Transkrip Narasi Suara (A-Roll)</span>
              <span class="text-ochre">2 Kata Kunci Kontekstual Terdeteksi</span>
            </div>
            <p class="text-base text-ink leading-relaxed">
              "Setelah fajar menyingsing di atas 
              <span class="bg-ochre/25 text-ochre border border-ochre/50 px-1.5 py-0.5 rounded-[2px] font-medium mx-1">
                pegunungan berkabut
              </span>, 
              perjalanan berlanjut menyusuri 
              <span class="bg-moss/25 text-moss border border-moss/50 px-1.5 py-0.5 rounded-[2px] font-medium mx-1">
                sungai deras
              </span> 
              hingga mencapai muara pantai selatan."
            </p>
          </div>

          <!-- Jalur Tracks Mini Statis (Penggaris, V2, A1) -->
          <div class="space-y-3 bg-well border border-edge rounded-sm p-4">
            
            <!-- Penggaris Waktu Statis -->
            <div class="relative h-7 border-b border-edge font-barlow text-xs text-mist tabular-nums overflow-hidden flex items-end">
              <div class="w-1/4 border-l border-mist/40 pl-1.5 pb-1">00:00:00:00</div>
              <div class="w-1/4 border-l border-edge pl-1.5 pb-1">00:00:02:15</div>
              <div class="w-1/4 border-l border-mist/40 pl-1.5 pb-1">00:00:05:00</div>
              <div class="w-1/4 border-l border-edge pl-1.5 pb-1">00:00:07:15</div>

              <!-- Playhead Signal Statis -->
              <div class="absolute left-[65%] top-0 bottom-0 w-[2px] bg-signal">
                <div class="w-0 h-0 border-l-[4px] border-l-transparent border-r-[4px] border-r-transparent border-t-[6px] border-t-signal -ml-[3px]"></div>
              </div>
            </div>

            <!-- Track V2: B-Roll Klip Tersusun (Statis) -->
            <div class="flex items-center gap-3">
              <span class="w-8 font-mono text-xs text-mist text-right font-medium">V2</span>
              <div class="flex-1 h-10 bg-bay rounded-[2px] border border-edge relative overflow-hidden">
                <!-- Klip 1: B-Roll Eksternal (Ochre) -->
                <div class="absolute top-1 bottom-1 left-[12%] w-[38%] bg-ochre border border-ochre/70 rounded-[2px] px-3 flex items-center justify-between text-xs text-ink font-medium">
                  <span class="truncate">Pegunungan Kabut Pexels</span>
                  <span class="font-barlow tabular-nums text-xs opacity-90 ml-1">3.8s</span>
                </div>

                <!-- Klip 2: Aset Internal Studio (Moss) -->
                <div class="absolute top-1 bottom-1 left-[54%] w-[36%] bg-moss border border-moss/70 rounded-[2px] px-3 flex items-center justify-between text-xs text-ink font-medium">
                  <span class="truncate">Sungai Deras Internal</span>
                  <span class="font-barlow tabular-nums text-xs opacity-90 ml-1">3.6s</span>
                </div>
              </div>
            </div>

            <!-- Track A1: A-Roll Narasi (Teal-Tape Statis) -->
            <div class="flex items-center gap-3">
              <span class="w-8 font-mono text-xs text-mist text-right font-medium">A1</span>
              <div class="flex-1 h-10 bg-bay rounded-[2px] border border-edge relative flex items-center px-2">
                <div class="w-full h-8 bg-teal-tape border border-teal-tape/70 rounded-[2px] flex items-center justify-between px-3 text-xs text-ink">
                  <span class="font-medium truncate">Narasi_Ekspedisi_01.wav</span>
                  <span class="font-barlow tabular-nums text-xs">0.0s - 10.0s</span>
                </div>
              </div>
            </div>

          </div>

          <!-- Keterangan Format Output Ekspor -->
          <div class="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs font-mono text-mist pt-2 border-t border-edge">
            <span>TRACK RESOLUSI: 1920x1080 (16:9)</span>
            <span>HASIL SINKRONISASI SIAP DIEKSPOR KE FINAL CUT PRO XML</span>
          </div>

        </div>

      </div>
    </section>

  </div>
</template>
