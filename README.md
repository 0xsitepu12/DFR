# DFR Analisis

Aplikasi desktop (Tauri + React, dengan inti parsing/analisis di Rust) untuk membaca rekaman
**Digital Fault Recorder (DFR)** gangguan transmisi, menampilkan waveform, dan memberi
estimasi awal jenis & lokasi gangguan.

## Struktur workspace

```
DFR/
├── Cargo.toml              # workspace root
├── apps/
│   └── dfr-desktop/        # UI desktop utama: Tauri + React + TypeScript
└── crates/
    ├── dfr-core/           # library murni: parsing format + analisis, tanpa dependensi GUI
    │   ├── src/
    │   │   ├── model.rs            # domain model: Recording, AnalogChannel, DigitalChannel
    │   │   ├── format/
    │   │   │   ├── mod.rs          # FormatError
    │   │   │   └── carrick.rs      # parser format "Carrick / iQ-Plus" (.cdf.zip)
    │   │   └── analysis/
    │   │       ├── phasor.rs       # estimasi phasor fundamental (DFT satu-siklus)
    │   │       ├── classify.rs     # klasifikasi jenis gangguan dari arus
    │   │       └── locate.rs       # estimasi lokasi gangguan (metode reaktansi)
    │   └── tests/
    │       ├── fixtures/sample.zip # contoh rekaman DFR asli (gitignored, lokal saja — lihat catatan di bawah)
    │       └── parse_carrick.rs
```

`dfr-core` sengaja dipisah dari GUI: semua logika parsing dan analisis bisa diuji dan
dipakai ulang (misal untuk CLI atau batch processing) tanpa menyeret dependensi GUI apa pun.

## Menjalankan aplikasi desktop (Tauri + React)

```powershell
Set-Location apps\dfr-desktop
npm install
npm run tauri dev
```

Build pertama kali mengunduh dependency Rust dan frontend. Aplikasi menggunakan
Tauri + React + TypeScript; `dfr-core` menangani parsing dan analisis di Rust.

Tauri di Windows membutuhkan Microsoft C++ Build Tools, WebView2 Runtime, Rust MSVC, dan
Node.js/npm. Paket Tauri berada di `apps/dfr-desktop/` dan sengaja dikecualikan dari root
Cargo workspace.

### Menjalankan test

```powershell
cargo test -p dfr-core
```

Test `parse_carrick.rs` memverifikasi parser terhadap satu file DFR asli. File itu berisi
data gangguan nyata milik satu gardu induk PLN, jadi **sengaja tidak di-commit** ke repo
publik ini (lihat `.gitignore`). Untuk menjalankan test ini secara lokal, taruh file rekaman
`.cdf.zip` Anda sendiri di `crates/dfr-core/tests/fixtures/sample.zip` — tanpa file itu, test
ini akan gagal dengan "fixture should exist" dan bisa diabaikan.

## Prasyarat toolchain (Windows)

Tauri di Windows **wajib** pakai toolchain MSVC — linker GNU (MinGW-w64) gagal dengan
error `export ordinal too large` saat me-link binding WebView2/wry, jadi Visual Studio
C++ Build Tools tidak bisa dihindari untuk menjalankan `apps/dfr-desktop`.

- Rust: diinstal via [rustup](https://rustup.rs), target `x86_64-pc-windows-msvc`
- Visual Studio C++ Build Tools (workload "Desktop development with C++")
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
  (volt/ampere). Blok sisanya membawa status `DigitalChannelCount` channel digital sebagai
  bitmask, 32 channel per blok 32-bit, diurutkan berdasarkan `ChannelNumber`.

Struktur ini ditemukan dengan membongkar langsung file contoh (lihat
`crates/dfr-core/src/format/carrick.rs` untuk detail & komentar), bukan dari dokumentasi
resmi vendor — jika ada rekaman dari device/firmware lain yang gagal diparse, kemungkinan ada
variasi skema yang belum tercakup.

## Keterbatasan analisis saat ini

- **Klasifikasi gangguan** (`analysis::classify`) memakai ambang sederhana (rasio arus
  fasa/tanah terhadap arus nominal) pada magnitudo satu siklus. Satu fasa yang melewati
  ambang tanpa arus tanah yang terkonfirmasi tidak langsung dilabeli sebagai gangguan tanah;
  ini bukan algoritma proteksi penuh.
- **Lokasi gangguan** (`analysis::locate`) memakai metode reaktansi satu-sisi tanpa faktor
  kompensasi urutan-nol (k0). Hasilnya adalah estimasi awal untuk mempersempit area
  pencarian di lapangan, bukan angka final — terutama untuk gangguan yang melibatkan tanah.
- **Channel digital**: pemetaan bit-ke-channel (`ChannelNumber` berurutan ke bit dalam blok
  32-bit) belum terverifikasi dengan kejadian trip nyata; perlu divalidasi lagi jika akan
  dipakai untuk menentukan urutan kerja relai/CB secara presisi.

## Referensi alur analisis DFR

![Flow chart analisa DFR](assets/analysis/flow-chart-analisa-dfr.png)

Diagram ini menjadi referensi domain untuk pengembangan analisis penyebab gangguan: petir,
kontak pohon/hewan, USF, flying object, dan sagging konduktor. Diagram ini hanya disimpan
sebagai dokumentasi; antarmuka menampilkan checklist dalam bentuk tabel ringkas. Kriteria
referensi mencakup aktivitas `IN`/ripple tiga fasa, kenaikan `IN` selama minimal 120 ms dengan
arus tanah 0,6–0,9 pu, harmonik orde 2/4/6 dan THD, serta pembebanan pra-gangguan minimal 80%.

Tab Data Pengukuran menampilkan RMS arus/tegangan sebelum dan selama rentang kejadian, nilai
perubahannya, IN, ripple tegangan tiga fasa, beban pra-gangguan, durasi IN 0,6–0,9 pu, dan
unbalance/arus fasa rendah. Tab Grafik menampilkan spektrum batang harmonisa orde 2–10 dan THD
berdasarkan orde yang ditampilkan untuk tiap fasa tegangan atau arus pada rentang penanda terpilih.
Aktivitas petir tetap diisi manual; klasifikasi harmonisa orde 2/4/6 dan THD masih memerlukan
pemeriksaan manual.
Ambang awal yang dipakai adalah 10% untuk perubahan/ripple dan unbalance, 10% arus nominal
untuk mendefinisikan arus fasa rendah, serta arus nominal sebagai basis pu.

Hasil otomatis ini merupakan indikasi awal, bukan diagnosis proteksi. Rentang pengukuran,
ambang, basis pu, harmonik, dan arti setiap cabang perlu divalidasi terhadap rekaman DFR/LDS
serta data proteksi feeder sebelum dipakai sebagai kesimpulan teknis.

## Menambah format DFR lain

Tambahkan modul baru di `crates/dfr-core/src/format/`, implementasikan fungsi yang
menghasilkan `model::Recording`, lalu ekspos lewat `dfr_core::load_record` (atau fungsi baru)
sesuai cara mendeteksi format dari isi file.
