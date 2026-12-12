# DFR Analisis

Aplikasi desktop (Tauri + React, dengan inti parsing/analisis di Rust) untuk membaca rekaman
**Digital Fault Recorder (DFR)** gangguan transmisi, menampilkan waveform, dan memberi
estimasi awal jenis & lokasi gangguan.

## Struktur workspace

```
DFR/
├── Cargo.toml                  # workspace root (hanya dfr-core)
├── apps/
│   └── dfr-desktop/            # aplikasi desktop: Tauri 2 + React 19 + TypeScript
│       ├── src/                # frontend
│       │   ├── App.tsx                 # state aplikasi, pemanggilan command, tab
│       │   ├── useInvoke.ts            # hook pemanggil command Tauri (debounce, buang balasan usang)
│       │   ├── settings.ts             # parameter analisis + batas input
│       │   ├── criteria.ts             # kriteria flowchart dari hasil ukur (satu sumber untuk semua tab)
│       │   ├── faultTree.ts            # jalur flowchart → penyebab
│       │   ├── causeLikelihood.ts      # persentase kemungkinan tiap penyebab
│       │   ├── WaveformPage.tsx        # tab Grafik
│       │   ├── BreakerTimeline.tsx     # baris PMT (lepas/masuk, trip, A/R) di grafik gelombang
│       │   ├── AnalysisPage.tsx        # tab Analisis (tabel mode engineer)
│       │   ├── CycleTrendPanel.tsx     # tren arus fasa, IN & tegangan per siklus (tab Analisis)
│       │   ├── SplashScreen.tsx        # logo pembuka saat aplikasi dijalankan (+ SplashScreen.css)
│       │   ├── StartScreen.tsx         # layar awal: daftar rekaman terakhir dan detailnya
│       │   ├── AnalysisComparisonPage.tsx  # Bandingkan analisa: dua rekaman A dan B (+ analysisComparison.ts, ComparisonTrends.tsx)
│       │   ├── recentRecordings.ts     # daftar rekaman terakhir di localStorage
│       │   ├── AnalysisFlowchart.tsx   # tab Alur analisis (diagram)
│       │   ├── JournalPage.tsx         # tab Jurnal (ringkasan literatur gangguan pohon)
│       │   └── formatters.ts, timeAxis.ts, types.ts, NumberInput.tsx, LightningToggle.tsx, WaveformChart.tsx
│       └── src-tauri/src/      # backend
│           ├── lib.rs                  # command Tauri + validasi bersama
│           └── measurements.rs         # RMS, ripple, harmonisa, kriteria hewan
└── crates/
    └── dfr-core/               # library murni: parsing format + analisis, tanpa dependensi GUI
        ├── src/
        │   ├── model.rs                # domain model: Recording, AnalogChannel, DigitalChannel
        │   ├── feeder.rs               # pengelompokan channel per feeder ("VR <FEEDER>", ...)
        │   ├── digital.rs              # channel digital per bay: jenis sinyal, fasa, polaritas, perubahan status
        │   ├── format/
        │   │   ├── mod.rs              # FormatError
        │   │   └── carrick.rs          # parser format "Carrick / iQ-Plus" (.cdf.zip)
        │   └── analysis/
        │       ├── phasor.rs           # estimasi phasor fundamental (DFT satu-siklus)
        │       ├── classify.rs         # klasifikasi jenis gangguan dari arus
        │       └── locate.rs           # estimasi lokasi gangguan (metode reaktansi)
        └── tests/
            ├── fixtures/sample.zip     # contoh rekaman DFR asli (gitignored, lokal saja — lihat catatan di bawah)
            └── parse_carrick.rs
```

`dfr-core` sengaja dipisah dari GUI: semua logika parsing dan analisis bisa diuji dan
dipakai ulang (misal untuk CLI atau batch processing) tanpa menyeret dependensi GUI apa pun.

Di frontend, aturan analisis hanya ada di `criteria.ts` dan `faultTree.ts`. Ketiga tab membaca
hasil yang sama dari `App.tsx`, jadi satu kriteria tidak pernah dihitung dua kali dengan cara
berbeda. Komponen tampilan tidak memanggil backend sendiri.

## Menjalankan aplikasi desktop (Tauri + React)

```powershell
Set-Location apps\dfr-desktop
npm install
npm run tauri dev
```

Build pertama kali mengunduh dependency Rust dan frontend. Paket Tauri berada di
`apps/dfr-desktop/` dan sengaja dikecualikan dari root Cargo workspace.

Jika repo berada di folder yang disinkronkan (OneDrive, Dropbox), arahkan folder build Rust ke
luar folder itu. Sinkronisasi bisa mengunci file hasil build dan membuat build gagal atau
lambat:

```powershell
$env:CARGO_TARGET_DIR = "D:\cargo-target\dfr-desktop"
```

### Menjalankan test

```powershell
# library parsing + analisis
cargo test -p dfr-core

# backend aplikasi
Set-Location apps\dfr-desktop\src-tauri
cargo test --lib
cargo clippy --all-targets

# frontend (cek tipe)
Set-Location ..
npx tsc --noEmit
```

Test `parse_carrick.rs` memverifikasi parser terhadap satu file DFR asli. File itu berisi
data gangguan nyata milik satu gardu induk PLN, jadi **sengaja tidak di-commit** ke repo
publik ini (lihat `.gitignore`). Untuk menjalankan test ini secara lokal, taruh file rekaman
`.cdf.zip` Anda sendiri di `crates/dfr-core/tests/fixtures/sample.zip` — tanpa file itu, test
ini akan gagal dengan "fixture should exist" dan bisa diabaikan.

## Membuat installer Windows

```powershell
Set-Location apps\dfr-desktop
$env:CARGO_TARGET_DIR = "D:\cargo-target\dfr-desktop-release"
npm run tauri build
```

Hasilnya satu file setup NSIS di
`<CARGO_TARGET_DIR>
eleaseundle
sis\DFR Analisis_<versi>_x64-setup.exe`:

- Instal per user (tanpa hak admin), dengan shortcut Start Menu dan uninstaller.
- Ukurannya sekitar 2 MB. Bila PC belum punya WebView2 (Windows 11 dan PC dengan Edge terbaru
  biasanya sudah punya), setup mengunduhnya saat instal, jadi perlu internet.
- Untuk PC tanpa internet, buat varian offline yang membawa installer WebView2 (sekitar 290 MB):
  `npm run tauri build -- --config '{"bundle":{"windows":{"webviewInstallMode":{"type":"offlineInstaller"}}}}'`.
- Supaya ringan, WebView2 dijalankan tanpa akselerasi GPU dan tanpa layanan latar belakang
  (`additionalBrowserArgs` di `tauri.conf.json`), dan Rust dioptimalkan untuk ukuran
  (`opt-level = "s"`).
- Build pertama mengunduh NSIS dan WebView2, jadi perlu internet.
- Setup belum ditandatangani (code signing). Windows SmartScreen bisa menampilkan
  "Windows protected your PC"; pilih **More info → Run anyway**.

Versi aplikasi ada di `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, dan `package.json`;
naikkan ketiganya bersamaan. Ikon di `src-tauri/icons` dibuat dari satu PNG 1024 × 1024 dengan
`npx tauri icon <file.png>` (hapus folder `android`, `ios`, dan logo `Square*` yang ikut dibuat).

## Prasyarat toolchain (Windows)

Tauri di Windows **wajib** pakai toolchain MSVC — linker GNU (MinGW-w64) gagal dengan
error `export ordinal too large` saat me-link binding WebView2/wry, jadi Visual Studio
C++ Build Tools tidak bisa dihindari untuk menjalankan `apps/dfr-desktop`.

- Rust: diinstal via [rustup](https://rustup.rs), target `x86_64-pc-windows-msvc`
- Visual Studio C++ Build Tools (workload "Desktop development with C++")
- WebView2 Runtime (sudah terpasang di Windows 11)
- Node.js/npm untuk sisi frontend (`apps/dfr-desktop`)
- Editor yang disarankan: VS Code + ekstensi [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) dan [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer)

Mengerjakan `dfr-core` saja (library parsing + analisis, tanpa GUI) tidak perlu MSVC —
toolchain GNU + [MinGW-w64 WinLibs](https://winlibs.com/) cukup untuk `cargo check`/`cargo test`
di crate itu.

## Format file yang didukung

Vendor iQ-Plus/IDM Plus menyebut rekamannya `.cdf`, dikemas sebagai `.zip` berisi:

- satu `.xml` (skema `CarrickData`) — metadata stasiun, daftar channel, sampling rate, waktu
  mulai/trigger
- satu `.dat` — data biner `float32` little-endian, **channel-major** (setiap channel
  menempati blok `TotalNumberOfSamples` nilai yang berurutan, bukan interleaved per-sample).
  Blok pertama sejumlah `AnalogChannelCount` adalah sampel analog dalam satuan fisik
  (volt/ampere). Setelahnya ada `DigitalChannelCount` channel digital, urut `ChannelNumber`.
  Tiap channel digital adalah deret bit, satu bit per sampel (bit terendah dulu), diisi sampai
  `ceil(TotalNumberOfSamples / 8)` byte. Ukuran `.dat` harus tepat
  `analog × sampel × 4 + digital × ceil(sampel / 8)`.
- `NormalState` tiap channel digital dibaca untuk menentukan arti bit pada channel status PMT
  yang namanya tidak menyebut OPEN/CLOSE.

Struktur ini ditemukan dengan membongkar langsung file contoh (lihat
`crates/dfr-core/src/format/carrick.rs` untuk detail & komentar), bukan dari dokumentasi
resmi vendor — jika ada rekaman dari device/firmware lain yang gagal diparse, kemungkinan ada
variasi skema yang belum tercakup.

## Keterbatasan analisis saat ini

- **Klasifikasi gangguan** (`analysis::classify`) memakai ambang sederhana (rasio arus
  fasa/tanah terhadap arus nominal) pada magnitudo satu siklus. Satu fasa yang melewati
  ambang tanpa arus tanah yang terkonfirmasi tidak langsung dilabeli sebagai gangguan tanah;
  ini bukan algoritma proteksi penuh.
- **Lokasi gangguan** (`analysis::locate`) memakai metode reaktansi satu-sisi. Loop
  fasa-tanah dikompensasi faktor urutan-nol k0 = (X0 − X1) / (3·X1): arus loop =
  I fasa + k0 × (IR + IS + IT). Loop fasa-fasa dan tiga fasa tidak memakai k0. Resistansi
  diabaikan (k0 hanya dari reaktansi), jadi resistansi gangguan dan aliran beban dari ujung
  lain masih menggeser hasil. Hasilnya estimasi awal untuk mempersempit area pencarian di
  lapangan, bukan angka final.
- **Channel digital**: tata letak bit sudah dicocokkan dengan ukuran file dan urutan trip →
  PMT lepas → A/R pada tiga rekaman nyata. Perubahan status yang bertahan kurang dari 1 ms
  dianggap kedip dan dibuang. Jenis sinyal (PMT, trip, A/R, proteksi, teleproteksi) dan fasanya
  ditebak dari nama channel; nama di luar pola itu tampil sebagai "sinyal lain".

## Tab aplikasi

Setiap kali aplikasi dijalankan, logo pembuka tampil sekitar 2,5 detik: ubin biru muncul, gelombang dengan lonjakan gangguan tergambar, lalu titik gangguan berkilat. Klik atau tombol apa pun melewatinya; dengan pengaturan "kurangi animasi" di Windows logo tampil diam sebentar saja.

Sebelum rekaman dibuka, aplikasi menampilkan daftar rekaman terakhir (trigger, gardu, perangkat, bay, sampling, durasi, file) dengan panel detail. Buka file lewat tombol **Buka file…**, Ctrl+O, klik dua kali pada daftar, atau seret file `.cdf` / `.cdf.zip` ke jendela. Status bar di bawah menampilkan path file yang terbuka.
Hasil di **Analisa OK** dibuka dengan klik dua kali atau Enter; **Tutup rekaman** kembali ke tempat rekaman
dibuka (daftar atau Analisa OK), dan setelah hasil disimpan, **Lihat di Analisa OK** pada notifikasi langsung
membukanya. Di tab Grafik, zoom berhenti pada dua siklus. Tombol toolbar layar awal bisa dipindah dengan
panah kiri/kanan.

| Tab | Isi |
| --- | --- |
| **Grafik** | Waveform tegangan, arus, dan IN per feeder dengan dua penanda rentang kejadian. Baris terakhirnya **PMT**: satu garis per kutub PMT, trip, dan A/R bay terpilih pada sumbu waktu yang sama (garis tipis = masuk/tidak aktif, garis tebal = lepas/aktif, waktu tiap perubahan dalam ms dari trigger). Peringatan PMT tidak masuk lagi setelah A/R dan tautan ke bay lain yang PMT-nya bergerak tampil di samping judul halaman. Di sampingnya ada indikator petir (IN, durasi IN, ripple) dan spektrum harmonisa orde 2–10 + THD. |
| **Analisis** | Halaman padat untuk engineer. Baris atas berisi parameter: feeder, panjang saluran, X1, X0 (dengan k0 hasil hitungan di sampingnya), In, rasio pickup fasa/tanah, ambang perubahan dan ripple, input petir, serta titik sampel. Di bawahnya: satu baris hasil (jenis gangguan, lokasi, penyebab menurut flowchart dengan skornya); tren per siklus dari awal rekaman sampai +300 ms setelah trigger dalam tiga grafik dengan tombol zoom + / − yang sinkron (arus fasa skala log dengan saat kutub terbuka; arus netral IN dalam ampere dengan periode kenaikan yang dihitung, ambang, dan nilai pra-trigger; tegangan pu dengan pita 0,6–0,9 pu); tabel per kanal (RMS pra/kejadian, Δ, Kej/Pra, ripple, THD, H2/H4/H6, sel melewati ambang disorot); tabel keputusan flowchart (terukur, syarat, P(Ya), hasil); dan peringkat penyebab. |
| **Alur analisis** | Diagram flowchart penyebab gangguan, dengan jalur aktif, nilai ukur di tiap kotak, dan persentase tiap penyebab. |
| **Jurnal** | Ringkasan literatur gangguan pohon: perbandingan aturan POHON aplikasi dengan temuan jurnal, ciri gangguan pohon, dan ringkasan tiap makalah dengan tautan ke sumbernya (dibuka di browser). |

Parameter, input petir, dan rentang penanda dipakai bersama oleh tab Grafik, Analisis, dan Alur analisis.

### Bandingkan analisa

Dari layar awal, tombol **Pilih file untuk dibandingkan** membuka mode pilih: klik baris atau Spasi
mencentang dua rekaman (A dan B), lalu **Bandingkan 2/2** (atau Enter); **Batal** keluar dari mode pilih.
Rekaman yang sudah dipindah ke Analisa OK ikut tampil di bawah daftar ("Dari Analisa OK"), sehingga gangguan
baru bisa dibandingkan dengan kasus yang sudah dikonfirmasi.
Keduanya dihitung ulang seperti tab Analisis, di trigger masing-masing dengan penanda ±50 ms, tanpa disimpan
ke Analisa OK. **Kembali ke daftar** bisa dipakai kapan saja, juga saat perhitungan berjalan; membuka file
lain menunggu perhitungan yang sedang berjalan selesai, karena backend memegang satu rekaman.
Halamannya berisi:

- **Rekaman**: satu baris per rekaman (file, gardu, perangkat, trigger, fs, f, durasi, pra-trigger) dengan
  pilihan feeder dan input petir sendiri, lalu **parameter bersama** yang sama dengan tab Analisis
  (mengubahnya menghitung ulang keduanya). **Tukar A ⇄ B** membalik urutan.
- **Ringkasan hasil** (kiri) dan **tren per siklus** (kanan), sama lebar dan sama tinggi. Ringkasan:
  besaran | satuan | A | B | Δ (B − A) | Δ % terhadap A, dikelompokkan: klasifikasi, lokasi gangguan
  (jarak, % saluran, k0), arus, tegangan, dan THD (tanpa Δ %, karena sudah persen). Baris bertanda bila
  hasil teks A dan B berbeda.
- Tren: kolom A dan kolom B, masing-masing empat grafik ke bawah (arus fasa, arus netral, tegangan fasa,
  tegangan antar-fasa). Tiap grafik memakai skala sumbu y sendiri, supaya gangguan kecil tidak tampak
  datar di samping yang besar; sumbu waktu dihitung dari trigger masing-masing (ms) dan labelnya hanya di
  baris bawah. Satu tombol zoom di pojok kanan berlaku untuk semua grafik.
- **Pengukuran per kanal** (baris A dan B per kanal, 60%) di samping **harmonisa per fasa** (40%), seperti
  panel harmonisa di tab Grafik: pilih Tegangan atau Arus, kartu THD tegangan dan arus, dan batang orde
  2–10 per fasa untuk A dan B pada skala yang sama.
- **Evaluasi kriteria flowchart** (syarat sekali, lalu nilai dan status A dan B) di samping **kemungkinan
  penyebab** (skor A dan B per penyebab, tanda "Alur" pada hasil jalur flowchart).

## Alur analisis penyebab gangguan

![Flow chart analisa DFR](assets/analysis/flow-chart-analisa-dfr.png)

Diagram di atas adalah referensi domain. Aplikasi mengevaluasinya sebagai berikut
(Pra = satu siklus sebelum penanda awal; Kejadian = rentang di antara kedua penanda):

| Kotak | Syarat "Ya" (nilai awal) |
| --- | --- |
| Ada perubahan arus & tegangan? | \|ΔRMS\| ≥ 10% pada salah satu kanal |
| Terdapat IN? | Puncak IN fundamental ≥ rasio tanah × In |
| Aktivitas petir? | Input manual "Ya" |
| Ripple 3 fasa? | Ketiga fasa tegangan ≥ 10% pada siklus yang sama |
| Kenaikan IN & tegangan 0,6–0,9 pu? | IN fundamental ≥ 3× IN sebelum trigger (median, minimal 5% In) selama ≥ 120 ms berturut-turut, dicari di seluruh rekaman dan hanya selama ketiga arus fasa masih mengalir (≥ 10% arus sebelum trigger; setelah kutub PMT membuka, IN berasal dari ketidakseimbangan, bukan gangguan) **dan** salah satu tegangan fasa 0,6–0,9 pu pra |
| Unbalance & tegangan ≈ 0? | Unbalance arus ≥ 10% dengan fasa ≤ 10% In, **dan** fasa itu bertegangan ≤ 0,1 pu |
| Harmonik 2/4/6 & THD? | Gangguan 1 fasa-tanah, H2/H4/H6 ≥ 3% dan THD ≥ 20% pada arus fasa terganggu di rentang penanda (dihitung di backend, angka sama dengan spektrum harmonisa) |
| Beban ≥ 80% pra-gangguan? | Salah satu arus fasa pra ≥ 80% In |

Jalur: tanpa perubahan → **NSF**. Ada IN → petir **atau** ripple → **PETIR**; jika keduanya tidak,
lanjut berurutan ke **POHON**, **KONDUKTOR PUTUS**, **HEWAN**, lalu **USF**. Tanpa IN → beban
≥ 80% → **SAGGING KONDUKTOR**, selain itu **FLYING OBJECT**.

### Persentase kemungkinan

Setiap kotak keputusan juga diberi peluang "Ya" (0–100%) dari seberapa jauh nilai ukurnya dari
ambang: tepat di ambang 50%, jauh melewati mendekati 100%. Persentase tiap penyebab adalah
hasil kali peluang di sepanjang jalurnya, sehingga semua penyebab berjumlah 100% dan, untuk
pengukuran yang jelas, penyebab terbesar sama dengan hasil flowchart. Angka ini skor keyakinan
berbasis aturan, bukan statistik.

Hasil otomatis ini merupakan indikasi awal, bukan diagnosis proteksi. Rentang pengukuran,
ambang, basis pu, harmonik, dan arti setiap cabang perlu divalidasi terhadap rekaman DFR/LDS
serta data proteksi feeder sebelum dipakai sebagai kesimpulan teknis.

## Menambah format DFR lain

Tambahkan modul baru di `crates/dfr-core/src/format/`, implementasikan fungsi yang
menghasilkan `model::Recording`, lalu ekspos lewat `dfr_core::load_record` (atau fungsi baru)
sesuai cara mendeteksi format dari isi file.
