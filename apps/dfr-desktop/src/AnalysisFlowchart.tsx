import "./AnalysisFlowchart.css";

function Node({
  eyebrow,
  children,
}: {
  eyebrow: string;
  children: string;
}) {
  return (
    <div className="flow-node">
      <span>{eyebrow}</span>
      <strong>{children}</strong>
    </div>
  );
}

function Outcome({ children }: { children: string }) {
  return <span className="flow-outcome">{children}</span>;
}

export default function AnalysisFlowchart() {
  return (
    <section className="flow-card" aria-labelledby="flow-title">
      <div className="flow-heading">
        <div>
          <div className="eyebrow">PANDUAN REFERENSI</div>
          <h2 id="flow-title">Alur analisis gangguan</h2>
          <p>
            Gunakan waveform DFR dan data LDS untuk menelusuri indikasi.
            Diagram ini belum menjadi diagnosis otomatis.
          </p>
        </div>
        <span className="reference-chip">DFR + LDS</span>
      </div>

      <div className="flow-path" aria-label="Alur pemeriksaan awal">
        <Node eyebrow="MULAI">Gangguan</Node>
        <span className="flow-arrow" aria-hidden="true">→</span>
        <Node eyebrow="LANGKAH 1">Unduh DFR dan LDS</Node>
        <span className="flow-arrow" aria-hidden="true">→</span>
        <Node eyebrow="KEPUTUSAN 1">Perubahan arus dan tegangan?</Node>
        <div className="flow-branch flow-branch-first">
          <span className="branch-label no">TIDAK</span>
          <Outcome>NSF</Outcome>
        </div>
      </div>

      <div className="flow-path flow-path-next">
        <span className="branch-label yes">YA ↓</span>
        <Node eyebrow="KEPUTUSAN 2">
          Aktivitas petir, IN, dan ripple tiga fasa?
        </Node>
        <div className="flow-branch">
          <span className="branch-label yes">YA</span>
          <Outcome>Petir</Outcome>
        </div>
        <span className="branch-label no">TIDAK →</span>
        <Node eyebrow="KEPUTUSAN 3">Terdapat arus IN?</Node>
      </div>

      <div className="flow-lanes">
        <section className="flow-lane no-ground">
          <div className="lane-heading">
            <span className="lane-marker muted" />
            <div>
              <h3>Tidak ada IN</h3>
              <p>Tinjau kondisi arus sebelum gangguan.</p>
            </div>
          </div>
          <div className="lane-content">
            <Node eyebrow="KEPUTUSAN 4">Pembebanan pra-gangguan ≥80%?</Node>
            <div className="outcome-row">
              <Outcome>YA · Sagging konduktor</Outcome>
              <Outcome>TIDAK · Flying object</Outcome>
            </div>
          </div>
        </section>

        <section className="flow-lane ground">
          <div className="lane-heading">
            <span className="lane-marker blue" />
            <div>
              <h3>IN terdeteksi</h3>
              <p>Periksa arus tanah dan bentuk gelombang.</p>
            </div>
          </div>
          <div className="lane-content">
            <Node eyebrow="KEPUTUSAN 5">
              IN naik ≥120 ms dan arus tanah 0,6–0,9 pu?
            </Node>
            <div className="outcome-row">
              <Outcome>YA · Pohon</Outcome>
              <span className="branch-label no">TIDAK ↓</span>
            </div>
            <Node eyebrow="KEPUTUSAN 6">
              Unbalance arus dan arus fasa terganggu turun ke nol?
            </Node>
            <div className="outcome-row">
              <Outcome>YA · Konduktor putus</Outcome>
              <span className="branch-label no">TIDAK ↓</span>
            </div>
            <Node eyebrow="KEPUTUSAN 7">
              Harmonik ke-2/4/6 ≥3% dan THD &gt;20%?
            </Node>
            <div className="outcome-row">
              <Outcome>TIDAK · USF</Outcome>
              <Outcome>YA · Hewan</Outcome>
            </div>
          </div>
        </section>
      </div>
      <p className="flow-footnote">
        Ambang dan definisi perlu divalidasi dengan rekaman feeder sebelum
        digunakan sebagai kesimpulan teknis.
      </p>
    </section>
  );
}
