import type { AnalysisComparisonResult } from "./analysisComparison";
import { CAUSE_LABELS, type CauseKey } from "./faultTree";
import { fileNameOf, recordingPathKey } from "./recentRecordings";
import { formatNumber } from "./formatters";
import "./AnalysisComparisonPage.css";

interface AnalysisComparisonPageProps {
  results: AnalysisComparisonResult[];
  selectedPaths: string[];
  isLoading: boolean;
  loadingPath: string | null;
  error: string;
}

const CRITERIA = [
  ["change", "Perubahan arus/tegangan"],
  ["neutral", "Arus netral IN"],
  ["lightning", "Aktivitas petir"],
  ["ripple", "Ripple tiga fasa"],
  ["groundDuration", "Durasi kenaikan IN"],
  ["phaseVoltageSag", "Tegangan fasa"],
  ["groundRise", "Kenaikan IN dan tegangan"],
  ["unbalance", "Ketidakseimbangan arus"],
  ["brokenConductor", "Konduktor putus"],
  ["harmonics", "Harmonisa"],
  ["loading", "Beban pra-gangguan"],
] as const;

function formatCalculatedAt(value: string) {
  return new Intl.DateTimeFormat("id-ID", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function criterionStateLabel(state: string) {
  if (state === "yes") return "Terpenuhi";
  if (state === "no") return "Tidak terpenuhi";
  return "Belum diketahui";
}

function locationLabel(entry: AnalysisComparisonResult) {
  const { location, locationMessage } = entry.classification;
  if (!location) return locationMessage ?? "Belum tersedia";
  return `${formatNumber(location.distanceKm, 1)} km · ${formatNumber(location.percentOfLine, 1)}% panjang saluran`;
}

export function AnalysisComparisonPage({
  results,
  selectedPaths,
  isLoading,
  loadingPath,
  error,
}: AnalysisComparisonPageProps) {
  const selected = selectedPaths
    .map((path) => results.find((result) => recordingPathKey(result.path) === recordingPathKey(path)))
    .filter((result): result is AnalysisComparisonResult => result !== undefined);
  const [first, second] = selected;

  const summaryRows: [string, string, string][] = first && second
    ? [
      ["File", fileNameOf(first.path), fileNameOf(second.path)],
      ["Gardu", first.stationName, second.stationName],
      ["Perangkat", first.deviceName, second.deviceName],
      ["Feeder analisis", first.feederName, second.feederName],
      ["Waktu dihitung", formatCalculatedAt(first.calculatedAt), formatCalculatedAt(second.calculatedAt)],
      [
        "Penyebab utama",
        first.tree.activeOutcome ? CAUSE_LABELS[first.tree.activeOutcome] : "Belum terklasifikasi",
        second.tree.activeOutcome ? CAUSE_LABELS[second.tree.activeOutcome] : "Belum terklasifikasi",
      ],
      [
        "Skor tertinggi",
        `${first.likelihood.ranked[0]?.percent.toLocaleString("id-ID", { maximumFractionDigits: 0 }) ?? "—"}%`,
        `${second.likelihood.ranked[0]?.percent.toLocaleString("id-ID", { maximumFractionDigits: 0 }) ?? "—"}%`,
      ],
      ["Jenis gangguan", first.classification.faultType, second.classification.faultType],
      [
        "Sampel / waktu",
        `${first.sample.toLocaleString("id-ID")} · ${first.sampleTimeSeconds.toLocaleString("id-ID", { maximumFractionDigits: 3 })} s`,
        `${second.sample.toLocaleString("id-ID")} · ${second.sampleTimeSeconds.toLocaleString("id-ID", { maximumFractionDigits: 3 })} s`,
      ],
      ["Lokasi gangguan", locationLabel(first), locationLabel(second)],
    ]
    : [];

  return (
    <section className="page-content analysis-comparison-page" aria-labelledby="comparison-title">
      <header className="panel analysis-comparison-header">
        <div>
          <h1 id="comparison-title">Bandingkan analisa</h1>
          <p>Analisa dihitung ulang tanpa disimpan, memakai pengaturan aplikasi, feeder pertama, dan penanda ±50 ms dari trigger.</p>
        </div>
        <span className="analysis-comparison-selection-count">2 file</span>
      </header>

      {isLoading ? (
        <div className="panel analysis-comparison-empty" role="status" aria-live="polite">
          <h2>Menghitung analisa</h2>
          <p>{loadingPath ? fileNameOf(loadingPath) : "Menyiapkan file terpilih…"}</p>
        </div>
      ) : error ? (
        <div className="panel analysis-comparison-empty" role="alert">
          <h2>Perbandingan gagal dihitung</h2>
          <p>{error}</p>
        </div>
      ) : first && second ? (
        <div className="analysis-comparison-results">
          <div className="analysis-comparison-table-scroll">
            <table className="analysis-comparison-table" aria-label="Ringkasan perbandingan analisa">
              <thead>
                <tr>
                  <th scope="col">Ringkasan</th>
                  <th scope="col">{fileNameOf(first.path)}</th>
                  <th scope="col">{fileNameOf(second.path)}</th>
                </tr>
              </thead>
              <tbody>
                {summaryRows.map(([label, firstValue, secondValue]) => (
                  <tr key={label}>
                    <th scope="row">{label}</th>
                    <td>{firstValue}</td>
                    <td>{secondValue}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <details className="panel analysis-comparison-details">
            <summary>Bandingkan kriteria dan skor penyebab</summary>
            <div className="analysis-comparison-table-scroll">
              <table className="analysis-comparison-table" aria-label="Detail kriteria perbandingan">
                <thead>
                  <tr>
                    <th scope="col">Kriteria</th>
                    <th scope="col">{fileNameOf(first.path)}</th>
                    <th scope="col">{fileNameOf(second.path)}</th>
                  </tr>
                </thead>
                <tbody>
                  {CRITERIA.map(([key, label]) => {
                    const firstCriterion = first.criteria[key];
                    const secondCriterion = second.criteria[key];
                    return (
                      <tr key={key}>
                        <th scope="row">{label}</th>
                        {[firstCriterion, secondCriterion].map((criterion, index) => (
                          <td key={index}>
                            <span className={`analysis-comparison-state is-${criterion.state}`}>
                              {criterionStateLabel(criterion.state)}
                            </span>
                            <span className="analysis-comparison-measured">{criterion.measured}</span>
                            <small>{criterion.requirement}</small>
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                  {(Object.keys(CAUSE_LABELS) as CauseKey[]).map((key) => (
                    <tr key={key}>
                      <th scope="row">{CAUSE_LABELS[key]}</th>
                      {[first, second].map((entry) => (
                        <td key={entry.path}>
                          {entry.likelihood.percent[key].toLocaleString("id-ID", {
                            maximumFractionDigits: 1,
                          })}%
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      ) : (
        <div className="panel analysis-comparison-empty">
          <h2>Hasil perbandingan belum tersedia</h2>
          <p>Pilih dua file dari daftar Rekaman DFR untuk menghitung analisa.</p>
        </div>
      )}
    </section>
  );
}
