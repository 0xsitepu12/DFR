import { openUrl } from "@tauri-apps/plugin-opener";
import type { MouseEvent, ReactNode } from "react";
import {
  GROUND_IN_MIN_DURATION_MS,
  GROUND_RISE_FACTOR,
  GROUND_RISE_FLOOR_RATIO,
  PHASE_VOLTAGE_RANGE_PU,
} from "./criteria";
import { formatNumber } from "./formatters";
import "./AnalysisPage.css";

/**
 * Jurnal tab: what the literature on tree-contact faults says, set against the POHON rule of
 * the analysis flow. The app's own thresholds are read from criteria.ts so the comparison
 * follows any change to them.
 */

type Verdict = "aligned" | "differs" | "missing";

const VERDICT_LABELS: Record<Verdict, string> = {
  aligned: "Sejalan",
  differs: "Berbeda",
  missing: "Belum ada",
};

interface RuleComparison {
  rule: string;
  app: string;
  literature: string;
  verdict: Verdict;
}

interface Signature {
  feature: string;
  value: string;
  evidence: string;
  source: string;
}

interface Paper {
  id: string;
  title: string;
  authors: string;
  venue: string;
  scope: string;
  url: string;
  data: string;
  findings: string[];
  limits: string;
  relevance: string;
}

const [VOLTAGE_LOW_PU, VOLTAGE_HIGH_PU] = PHASE_VOLTAGE_RANGE_PU;

const RULES: RuleComparison[] = [
  {
    rule: "Kenaikan IN",
    app: `IN ≥ ${GROUND_RISE_FACTOR}× nilai pra-trigger (min. ${formatNumber(GROUND_RISE_FLOOR_RATIO * 100, 0)}% In), bertahan ≥ ${GROUND_IN_MIN_DURATION_MS} ms`,
    literature:
      "Asman: laju naik RMS IN, T10/90 ≥ 85,7 ms (“naik bertahap selama enam siklus”). Yang diukur laju naik, bukan lama bertahan: gangguan biasa yang diputus lambat (zona 2) ikut lolos aturan durasi.",
    verdict: "differs",
  },
  {
    rule: "Tegangan fasa",
    app: `${formatNumber(VOLTAGE_LOW_PU, 1)}–${formatNumber(VOLTAGE_HIGH_PU, 1)} pu`,
    literature:
      "Asman: tegangan tidak berubah sampai PMT bekerja. Penurunan ≥ 19,52% (di bawah ±0,80 pu) adalah ciri petir.",
    verdict: "differs",
  },
  {
    rule: "Referensi tegangan",
    app: "RMS satu siklus sebelum penanda awal",
    literature: "Asman: RMS setengah siklus sebelum awal gangguan, yaitu kondisi pra-gangguan, tidak bergantung pada penanda.",
    verdict: "differs",
  },
  {
    rule: "Resistansi gangguan",
    app: "Belum dihitung",
    literature:
      "Zhou: 30 flashover ke menara semuanya < 1 Ω; 12 dari 26 gangguan ke tanah > 10 Ω (11,3–37,2 Ω), semuanya pohon.",
    verdict: "missing",
  },
  {
    rule: "Jenis gangguan",
    app: "Tidak dicek khusus (cukup IN ada)",
    literature: "Umumnya satu fasa ke tanah: 73% kejadian pohon (Kulkarni); semua kasus Asman dan Zhou satu fasa.",
    verdict: "missing",
  },
  {
    rule: "Auto-reclose",
    app: "Tidak dipakai",
    literature:
      "Jalur arang tetap ada sehingga tegangan ulang langsung menghasilkan arus penuh (Wischkaemper). Zhou menyarankan status reclose sebagai data pendukung. Lihat panel Status PMT di tab Grafik.",
    verdict: "missing",
  },
  {
    rule: "Harmonisa dan frekuensi tinggi",
    app: "Tidak dipakai untuk pohon",
    literature: "Muncul saat busur, tetapi juga ada saat operasi normal; tidak andal sebagai pembeda (He; IEEE PES).",
    verdict: "aligned",
  },
];

const SIGNATURES: Signature[] = [
  {
    feature: "Resistansi transisi",
    value: "> 2–10 Ω; flashover ke menara < 1 Ω",
    evidence: "Kuat: 56 gangguan nyata 220–1000 kV",
    source: "Zhou 2025",
  },
  {
    feature: "Laju naik IN",
    value: "T10/90 ≥ 85,7 ms (petir sekitar 2 siklus)",
    evidence: "Lemah: 840 simulasi dan 1 rekaman lapangan",
    source: "Asman 2021",
  },
  {
    feature: "Penurunan tegangan",
    value: "Kecil, < ±20%",
    evidence: "Lemah: simulasi",
    source: "Asman 2021",
  },
  {
    feature: "Jenis gangguan",
    value: "Satu fasa ke tanah",
    evidence: "Sedang: 90 kejadian pohon 12,47 kV, 73% satu fasa",
    source: "Kulkarni 2010",
  },
  {
    feature: "Perkembangan",
    value: "Arus ±1 A selama menit, lalu melonjak saat jalur arang tersambung",
    evidence: "Eksperimen lapangan 12,47 kV",
    source: "Wischkaemper 2008",
  },
  {
    feature: "Pengulangan",
    value: "Recloser trip lalu reclose berulang dalam ±1,5 jam",
    evidence: "Kasus lapangan",
    source: "IEEE PES 2018",
  },
  {
    feature: "Bukan pembeda",
    value: "Harmonisa, frekuensi tinggi, sudut awal gangguan, sudut impedansi",
    evidence: "Tumpang tindih antar penyebab",
    source: "He 2024; Kulkarni 2010; Zhou 2025",
  },
];

const PAPERS: Paper[] = [
  {
    id: "asman",
    title: "Decision Tree Method for Fault Causes Classification Based on RMS-DWT Analysis in 275 kV Transmission Lines Network",
    authors: "Asman, Ab Aziz, Ungku Amirulddin, Ab Kadir",
    venue: "Applied Sciences 11(9) 4031, 2021",
    scope: "TNB Malaysia · 275 kV",
    url: "https://www.mdpi.com/2076-3417/11/9/4031",
    data: "840 kasus simulasi MATLAB/Simulink (saluran 300 km, 100 sampel/siklus, satu fasa ke tanah) dan 1 rekaman pohon lapangan (30 Des 2019, < 10 km dari gardu).",
    findings: [
      "RMS IN pohon naik bertahap selama enam siklus (120 ms pada 50 Hz); tegangan tidak berubah sampai PMT bekerja.",
      "Petir: arus naik dalam 2 siklus, sekitar 2 kA, tegangan turun lebih dari 20%.",
      "Decision tree: T10/90 ≥ 0,0857 s → pohon; selain itu penurunan tegangan ≥ 19,52% → petir. Akurasi rata-rata 97,4%.",
    ],
    limits:
      "Model pohon dibuat lambat dan nilai resistansinya tidak ditulis, sehingga akurasi pada simulasi cenderung melingkar. Validasi lapangan hanya satu rekaman per penyebab (RMSE 0,0696, satuan tidak disebut).",
    relevance: "Paling dekat dengan aturan POHON aplikasi; angka 120 ms kemungkinan berasal dari “enam siklus”.",
  },
  {
    id: "zhou",
    title: "1-ohm Impedance Criterion for Diagnosis of Single-Phase Ground Fault of Transmission Line",
    authors: "Zhou, Wang, Yao, Feng, Hu, Fu, Li",
    venue: "IEEE Access 13: 1680–1687, 2025",
    scope: "State Grid Hubei · 220–1000 kV",
    url: "https://ieeexplore.ieee.org/document/10816416/",
    data: "56 gangguan nyata satu fasa ke tanah (30 flashover ke menara, 26 ke tanah) dari rekaman dua ujung yang tersinkron GPS.",
    findings: [
      "Resistansi busur R = 1050·L/I (Ω, m, A): < 0,3 Ω pada 220 kV untuk 10–50 kA. Pembumian menara dan kawat tanah setara 1–2 Ω.",
      "Flashover ke menara (petir, burung) semuanya < 1 Ω, rata-rata 0,5 Ω. 88,5% gangguan ke tanah > 2 Ω; 12 kasus > 10 Ω, semuanya pohon.",
      "Sudut impedansi tidak bisa dipakai: menara 61–86°, tanah 3–92°.",
      "Rumus teknik: Z_M = Z1 + 0,6·Rg·(1 + |I_N|/|I_M|).",
    ],
    limits:
      "Butuh rekaman dua ujung. Nilai di sekitar 1 Ω ambigu. Teks menyebut rentang 1–24 Ω, tetapi ada sampel 37,2 Ω.",
    relevance:
      "Bukti terkuat. Rekaman aplikasi satu ujung, jadi estimasi R lebih besar dari nilai sebenarnya, tetapi < 1 Ω dan > 10 Ω masih dapat dibedakan bila parameter saluran per bay diketahui.",
  },
  {
    id: "wischkaemper",
    title: "Electrical Characterization of Vegetation Contacts with Distribution Conductors – Investigation of Progressive Fault Behavior",
    authors: "Wischkaemper, Benner, Russell",
    venue: "IEEE PES, 2008",
    scope: "Texas A&M · 12,47 kV",
    url: "https://wildfiremitigation.tees.tamus.edu/wp-content/uploads/2025/11/Electrical_characterization_of_vegetation_contacts_with_distribution_conductors_-_investigation_of_progressive_fault_behavior.pdf",
    data: "Dahan 1,25–2,5 cm direntangkan antara fasa dan netral (jarak 1,3 m) pada penyulang aktif; rekaman di gardu 256 sampel/siklus.",
    findings: [
      "Arus sekitar 1 A selama 4 mnt 38 dtk dan 4 mnt 55 dtk saat dahan mengarang.",
      "Transisi mendadak ke arus penuh saat jalur arang dari kedua sisi tersambung.",
      "Busur berulang 19 dan 13 kali (±15 siklus); busur terakhir 172 siklus dan 6,5 dtk.",
      "Diberi tegangan ulang, arus langsung penuh karena jalur arang masih ada.",
    ],
    limits: "Jaringan distribusi; arus dibatasi resistor 500 Ω (maksimum 14,4 A).",
    relevance:
      "Proses bertahap berlangsung dalam menit, jauh lebih lama dari jendela rekaman DFR. Reclose ke dahan yang sudah mengarang cenderung gagal.",
  },
  {
    id: "he",
    title: "Characteristic Quantity Analysis of Single-Phase Contact Tree Ground Fault of Distribution Network Overhead Lines",
    authors: "He, Zhou, Li, Zhang, Liang, Shang, Ning",
    venue: "Energies 17(1) 132, 2024",
    scope: "Yunnan · 10 kV tanpa pembumian",
    url: "https://www.mdpi.com/1996-1073/17/1/132",
    data: "Eksperimen kontak dahan pada saluran 10 kV dengan beberapa jenis pohon.",
    findings: [
      "Resistansi kontak awal 10⁵–10⁶ Ω, arus ratusan mA; resistansi turun seiring pengarangan.",
      "Busur padam dan menyala tiap titik nol arus sehingga muncul harmonisa dan frekuensi tinggi, tetapi keduanya juga ada saat normal.",
      "Ciri unik: arus naik terus sementara tegangan fasa hampir tetap.",
    ],
    limits: "Sistem tidak dibumikan; relevansi ke 150 kV yang dibumikan efektif terbatas.",
    relevance: "Mendukung ciri “arus naik bertahap, tegangan hampir tetap”.",
  },
  {
    id: "kulkarni",
    title: "Waveform Characterization of Animal Contact, Tree Contact, and Lightning Induced Faults",
    authors: "Kulkarni, Allen, Lee, Chopra, Santoso, Short",
    venue: "IEEE PES General Meeting, 2010",
    scope: "Utilitas AS · 12,47 kV",
    url: "https://grouper.ieee.org/groups/td/dist/presentations/2010-07-Waveform-Characteristics-of-Faults.pdf",
    data: "143 kejadian pohon, 66 hewan, 28 petir; jendela 10 siklus, 128–256 sampel/siklus.",
    findings: [
      "Satu fasa: pohon 73%, hewan 87%, petir 42%.",
      "Sudut awal gangguan dekat puncak gelombang pada 70–84% kejadian untuk semua penyebab.",
      "“A fault cannot be completely described by a single characteristic.”",
    ],
    limits: "Distribusi; tabel fasa hanya memakai 90 kejadian pohon.",
    relevance: "Satu fasa ke tanah menjadi syarat pendukung, bukan penentu.",
  },
  {
    id: "ieee-pes",
    title: "Electric Signatures of Power Equipment Failures",
    authors: "IEEE PES Working Group on Power Quality Data Analytics",
    venue: "Laporan teknis, Des 2018",
    scope: "Kumpulan kasus distribusi",
    url: "https://grouper.ieee.org/groups/td/pq/data/downloads/Signatures_Equipment_Failures_V2018Dec.pdf",
    data: "Kasus lapangan dari beberapa utilitas.",
    findings: [
      "Gelombang kontak pohon tidak punya ciri unik (tanpa osilasi frekuensi tinggi atau bentuk kotak).",
      "Satu kasus hilang sendiri dalam 1 siklus karena dahan terbakar lalu jatuh.",
      "Tiga gangguan dalam ±1,5 jam, masing-masing recloser trip lalu reclose.",
    ],
    limits: "Kumpulan kasus, bukan studi statistik.",
    relevance: "Gangguan pohon sering berulang; riwayat trip bay ikut menjadi petunjuk.",
  },
  {
    id: "minnaar",
    title: "The Characterisation and Automatic Classification of Transmission Line Faults",
    authors: "Minnaar (Eskom)",
    venue: "Disertasi PhD, University of Cape Town, 2014",
    scope: "Eskom · 220/275/400 kV",
    url: "https://open.uct.ac.za/server/api/core/bitstreams/da510552-94eb-4d22-9c50-dd90b33fe884/content",
    data: "Gangguan transmisi Eskom dengan catatan penyebab hasil investigasi.",
    findings: [
      "Penyebab utama: burung (38%), petir (26%), kebakaran (22%); pohon bukan kelas utama karena jalur saluran dibersihkan.",
      "Resistansi gangguan 1 dan 2 siklus setelah awal gangguan dipakai sebagai fitur klasifikasi.",
      "Arus gangguan kebakaran mengalir lewat udara dan asap.",
    ],
    limits: "Tidak ada kelas pohon.",
    relevance: "Relevan untuk kebakaran lahan di bawah saluran.",
  },
];

const UNREAD: { label: string; url: string; note: string }[] = [
  {
    label: "IET High Voltage, doi 10.1049/hve2.12469",
    url: "https://ietresearch.onlinelibrary.wiley.com/doi/10.1049/hve2.12469",
    note: "Situs menolak akses otomatis (HTTP 403).",
  },
  {
    label: "IET Generation, Transmission & Distribution, doi 10.1049/gtd2.70439",
    url: "https://ietresearch.onlinelibrary.wiley.com/doi/10.1049/gtd2.70439",
    note: "Situs menolak akses otomatis (HTTP 403).",
  },
  {
    label: "Arc characteristics of tree-wire discharge fault in distribution line",
    url: "https://www.sciencedirect.com/science/article/abs/pii/S0378779624000981",
    note: "Hanya abstrak: resistansi dahan berubah dalam lima tahap.",
  },
  {
    label: "Lokasi gangguan satu ujung lewat resistansi transisi (Frontiers, 2021)",
    url: "https://www.frontiersin.org/journals/energy-research/articles/10.3389/fenrg.2021.772345/full",
    note: "Calon metode estimasi resistansi dari satu ujung; belum dibedah.",
  },
];

/** External pages open in the default browser, not inside the app window. */
function ExternalLink({ url, children }: { url: string; children: ReactNode }) {
  function open(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    void openUrl(url).catch(() => undefined);
  }
  return (
    <a className="journal-link" href={url} onClick={open} title={url}>
      {children}
    </a>
  );
}

export function JournalPage() {
  return (
    <section className="page-content eng-page journal-page" aria-labelledby="journal-title">
      <header className="page-title-row">
        <h1 id="journal-title">Ringkasan jurnal</h1>
        <p>Gangguan pohon pada saluran udara · 7 sumber dibaca · dibandingkan dengan aturan POHON pada alur analisis</p>
      </header>

      <section className="panel eng-section" aria-labelledby="journal-conclusion">
        <header className="eng-section-header">
          <h2 className="eng-section-title" id="journal-conclusion">Kesimpulan</h2>
          <span className="eng-section-meta">Dibaca 8 Des 2026</span>
        </header>
        <ol className="journal-conclusions">
          <li>
            Angka {GROUND_IN_MIN_DURATION_MS} ms kemungkinan berasal dari “enam siklus” pada Asman. Asman mengukur
            <strong> laju naik</strong> IN, sedangkan aplikasi mengukur <strong>lama IN bertahan</strong>.
          </li>
          <li>
            Rentang tegangan {formatNumber(VOLTAGE_LOW_PU, 1)}–{formatNumber(VOLTAGE_HIGH_PU, 1)} pu tidak didukung
            jurnal: pada gangguan pohon tegangan hampir tidak turun.
          </li>
          <li>
            Bukti terkuat dari data nyata adalah <strong>resistansi gangguan</strong>: &gt; 10 Ω untuk pohon,
            &lt; 1 Ω untuk flashover ke menara. Aplikasi belum menghitungnya.
          </li>
        </ol>
      </section>

      <section className="panel eng-section" aria-labelledby="journal-rules">
        <header className="eng-section-header">
          <h2 className="eng-section-title" id="journal-rules">Aturan POHON aplikasi dibandingkan literatur</h2>
          <span className="eng-section-meta">Nilai aplikasi dibaca dari kriteria yang berlaku</span>
        </header>
        <div className="eng-table-wrap">
          <table className="eng-table journal-table">
            <thead>
              <tr>
                <th scope="col">Aturan</th>
                <th scope="col">Aplikasi</th>
                <th scope="col">Literatur</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {RULES.map((rule) => (
                <tr key={rule.rule}>
                  <th scope="row">{rule.rule}</th>
                  <td>{rule.app}</td>
                  <td>{rule.literature}</td>
                  <td>
                    <span className={`journal-verdict ${rule.verdict}`}>{VERDICT_LABELS[rule.verdict]}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel eng-section" aria-labelledby="journal-signatures">
        <header className="eng-section-header">
          <h2 className="eng-section-title" id="journal-signatures">Ciri gangguan pohon pada saluran transmisi</h2>
          <span className="eng-section-meta">Diurutkan dari bukti terkuat</span>
        </header>
        <div className="eng-table-wrap">
          <table className="eng-table journal-table">
            <thead>
              <tr>
                <th scope="col">Ciri</th>
                <th scope="col">Nilai</th>
                <th scope="col">Bukti</th>
                <th scope="col">Sumber</th>
              </tr>
            </thead>
            <tbody>
              {SIGNATURES.map((signature) => (
                <tr key={signature.feature}>
                  <th scope="row">{signature.feature}</th>
                  <td>{signature.value}</td>
                  <td>{signature.evidence}</td>
                  <td>{signature.source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="journal-papers">
        {PAPERS.map((paper) => (
          <article className="panel eng-section journal-paper" key={paper.id} aria-labelledby={`paper-${paper.id}`}>
            <header className="journal-paper-header">
              <h2 className="eng-section-title" id={`paper-${paper.id}`}>
                <ExternalLink url={paper.url}>{paper.title}</ExternalLink>
              </h2>
              <p>
                {paper.authors} · {paper.venue} · <span className="journal-scope">{paper.scope}</span>
              </p>
            </header>
            <dl className="journal-facts">
              <dt>Data</dt>
              <dd>{paper.data}</dd>
              <dt>Temuan</dt>
              <dd>
                <ul>
                  {paper.findings.map((finding) => <li key={finding}>{finding}</li>)}
                </ul>
              </dd>
              <dt>Batasan</dt>
              <dd>{paper.limits}</dd>
              <dt>Untuk aplikasi</dt>
              <dd>{paper.relevance}</dd>
            </dl>
          </article>
        ))}
      </div>

      <section className="panel eng-section" aria-labelledby="journal-unread">
        <header className="eng-section-header">
          <h2 className="eng-section-title" id="journal-unread">Belum terbaca penuh</h2>
          <span className="eng-section-meta">Unduh PDF-nya agar dapat dibedah</span>
        </header>
        <ul className="journal-unread">
          {UNREAD.map((item) => (
            <li key={item.url}>
              <ExternalLink url={item.url}>{item.label}</ExternalLink>
              <span>{item.note}</span>
            </li>
          ))}
        </ul>
      </section>
    </section>
  );
}
