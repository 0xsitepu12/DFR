import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Chart as ChartJS,
  LinearScale,
  LineElement,
  PointElement,
  Tooltip,
  type ChartData,
  type ChartOptions,
} from "chart.js";
import zoomPlugin from "chartjs-plugin-zoom";
import { Line } from "react-chartjs-2";
import AnalysisFlowchart from "./AnalysisFlowchart";
import type {
  AnalysisSummary,
  FeederSummary,
  RecordSummary,
  WaveSeries,
} from "./types";
import "./App.css";

ChartJS.register(LinearScale, LineElement, PointElement, Tooltip, zoomPlugin);

type ActiveTab = "analysis" | "waveform";
type TimeBounds = [number, number] | null;

const CHANNEL_COLORS: Record<string, string> = {
  VR: "#dc4f4f",
  VS: "#d7a62a",
  VT: "#4b8ff0",
  IR: "#dc4f4f",
  IS: "#d7a62a",
  IT: "#4b8ff0",
  IN: "#a77bf3",
};

function channelColor(name: string) {
  const prefix = name.split(" ")[0].toUpperCase();
  return CHANNEL_COLORS[prefix] ?? "#2eafff";
}

function formatStationTime(epochSeconds: number, withDate = false) {
  const date = new Date(epochSeconds * 1000);
  const pad = (value: number, size = 2) => String(value).padStart(size, "0");
  const time = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}.${pad(date.getUTCMilliseconds(), 3)}`;
  if (!withDate) return time;
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()} ${time}`;
}

function faultClass(severity: AnalysisSummary["severity"]) {
  return `severity severity-${severity}`;
}

function App() {
  const [record, setRecord] = useState<RecordSummary | null>(null);
  const [selectedFeeder, setSelectedFeeder] = useState("");
  const [activeTab, setActiveTab] = useState<ActiveTab>("analysis");
  const [sample, setSample] = useState(0);
  const [lengthKm, setLengthKm] = useState(100);
  const [x1, setX1] = useState(0.4);
  const [nominalCurrent, setNominalCurrent] = useState(500);
  const [phaseRatio, setPhaseRatio] = useState(1.5);
  const [groundRatio, setGroundRatio] = useState(0.3);
  const [waveforms, setWaveforms] = useState<WaveSeries[]>([]);
  const [analysis, setAnalysis] = useState<AnalysisSummary | null>(null);
  const [timeBounds, setTimeBounds] = useState<TimeBounds>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const feeder = useMemo(
    () => record?.feeders.find((item) => item.name === selectedFeeder) ?? null,
    [record, selectedFeeder],
  );

  async function openRecording() {
    const path = await open({
      multiple: false,
      filters: [{ name: "Rekaman DFR", extensions: ["zip", "cdf"] }],
    });
    if (typeof path !== "string") return;

    setBusy(true);
    setError("");
    setAnalysis(null);
    setWaveforms([]);
    setTimeBounds(null);
    try {
      const summary = await invoke<RecordSummary>("load_record", { path });
      setRecord(summary);
      setSelectedFeeder(summary.feeders[0]?.name ?? "");
      setSample(summary.triggerSampleIndex);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!record || !selectedFeeder) {
      setWaveforms([]);
      return;
    }
    let active = true;
    setWaveforms([]);
    setTimeBounds(null);
    invoke<WaveSeries[]>("get_waveforms", { feederName: selectedFeeder })
      .then((result) => {
        if (active) setWaveforms(result);
      })
      .catch((reason: unknown) => {
        if (active) setError(String(reason));
      });
    return () => {
      active = false;
    };
  }, [record, selectedFeeder]);

  useEffect(() => {
    if (!record || !selectedFeeder) {
      setAnalysis(null);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      invoke<AnalysisSummary>("analyze_record", {
        feederName: selectedFeeder,
        sample,
        lengthKm,
        x1OhmPerKm: x1,
        nominalCurrentAmps: nominalCurrent,
        excitationRatio: phaseRatio,
        groundRatio,
      })
        .then((result) => {
          if (active) setAnalysis(result);
        })
        .catch((reason: unknown) => {
          if (active) setError(String(reason));
        });
    }, 100);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    record,
    selectedFeeder,
    sample,
    lengthKm,
    x1,
    nominalCurrent,
    phaseRatio,
    groundRatio,
  ]);

  function updateTimeBounds(bounds: [number, number]) {
    if (Number.isFinite(bounds[0]) && Number.isFinite(bounds[1])) {
      setTimeBounds(bounds);
    }
  }

  function zoomAll(factor: number) {
    const maxTime = record
      ? ((record.sampleCount - 1) / record.sampleRateHz) * 1000
      : 0;
    const [min, max] = timeBounds ?? [0, maxTime];
    const center = (min + max) / 2;
    const nextSpan = Math.min(maxTime || max - min, (max - min) * factor);
    setTimeBounds([Math.max(0, center - nextSpan / 2), Math.min(maxTime, center + nextSpan / 2)]);
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark" aria-hidden="true">D</div>
          <div>
            <div className="brand-title">DFR Analisis</div>
            <div className="brand-subtitle">DIGITAL FAULT RECORDER</div>
          </div>
        </div>
        <div className="header-actions">
          {record && (
            <div className="record-identity">
              <span>{record.stationName}</span>
              <span className="identity-divider">/</span>
              <span>{record.deviceName}</span>
              <span className="identity-divider">·</span>
              <span>{record.sampleCount.toLocaleString("id-ID")} sampel</span>
            </div>
          )}
          <button className="button-primary" onClick={openRecording} disabled={busy}>
            <span aria-hidden="true">＋</span>
            {busy ? "Memuat..." : "Buka file DFR"}
          </button>
        </div>
      </header>

      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button aria-label="Tutup pesan" onClick={() => setError("")}>×</button>
        </div>
      )}

      {!record ? (
        <section className="empty-state">
          <div className="empty-orbit" aria-hidden="true">
            <span className="empty-wave wave-one" />
            <span className="empty-wave wave-two" />
            <span className="empty-wave wave-three" />
          </div>
          <div className="eyebrow">ANALISIS GANGGUAN TENAGA</div>
          <h1>Mulai dari rekaman DFR</h1>
          <p>
            Buka file rekaman untuk melihat waveform, indikasi klasifikasi,
            estimasi lokasi, dan panduan pemeriksaan.
          </p>
          <button className="button-primary button-large" onClick={openRecording} disabled={busy}>
            {busy ? "Memuat rekaman..." : "Pilih file DFR"}
          </button>
          <span className="file-hint">Format didukung: .CDF dan .ZIP</span>
        </section>
      ) : (
        <>
          <nav className="tabbar" aria-label="Bagian aplikasi">
            <button
              className={activeTab === "analysis" ? "tab active" : "tab"}
              onClick={() => setActiveTab("analysis")}
            >
              <span className="tab-symbol">◈</span> Analisis
            </button>
            <button
              className={activeTab === "waveform" ? "tab active" : "tab"}
              onClick={() => setActiveTab("waveform")}
            >
              <span className="tab-symbol">⌁</span> Grafik
            </button>
            <div className="record-meta">
              <span>{record.lineFrequencyHz} Hz</span>
              <span className="meta-dot" />
              <span>{record.sampleRateHz.toLocaleString("id-ID")} Hz sampling</span>
              <span className="meta-dot" />
              <span>{record.channels.filter((channel) => !channel.digital).length} analog</span>
            </div>
          </nav>

          {activeTab === "analysis" ? (
            <div className="page-content">
              <section className="control-grid" aria-label="Parameter analisis">
                <article className="panel control-card">
                  <div className="card-heading">
                    <span className="card-icon icon-feeder">⌁</span>
                    <div>
                      <h2>Feeder</h2>
                      <p>Pilih bay yang akan dianalisis</p>
                    </div>
                  </div>
                  {record.feeders.length ? (
                    <select
                      className="select-control"
                      value={selectedFeeder}
                      onChange={(event) => {
                        setSelectedFeeder(event.target.value);
                        setAnalysis(null);
                      }}
                    >
                      {record.feeders.map((item) => (
                        <option key={item.name} value={item.name}>{item.name}</option>
                      ))}
                    </select>
                  ) : (
                    <div className="empty-feeder">
                      <strong>Feeder lengkap tidak ditemukan.</strong>
                      {record.incompleteFeeders.length ? (
                        record.incompleteFeeders.map((item) => (
                          <span key={item.name}>
                            {item.name}: kurang {item.missing.join(", ")}
                          </span>
                        ))
                      ) : (
                        <span>Periksa penamaan channel VR/VS/VT, IR/IS/IT, dan IN.</span>
                      )}
                    </div>
                  )}
                  <div className="card-footnote">Nama channel harus konsisten pada satu feeder.</div>
                </article>

                <article className="panel control-card">
                  <div className="card-heading">
                    <span className="card-icon">☷</span>
                    <div>
                      <h2>Parameter saluran</h2>
                      <p>Nilai contoh; sesuaikan dengan data feeder</p>
                    </div>
                  </div>
                  <div className="parameter-list">
                    <ParameterInput label="Panjang saluran" unit="km" value={lengthKm} min={1} max={400} step={1} onChange={setLengthKm} />
                    <ParameterInput label="Reaktansi X1" unit="ohm/km" value={x1} min={0.1} max={1} step={0.01} onChange={setX1} />
                    <ParameterInput label="Arus nominal" unit="A" value={nominalCurrent} min={10} max={3000} step={10} onChange={setNominalCurrent} />
                  </div>
                </article>

                <article className="panel control-card">
                  <div className="card-heading">
                    <span className="card-icon icon-threshold">⌖</span>
                    <div>
                      <h2>Ambang klasifikasi</h2>
                      <p>Magnitudo arus satu siklus</p>
                    </div>
                  </div>
                  <div className="parameter-list">
                    <ParameterInput label="Rasio arus fasa" value={phaseRatio} min={1.1} max={5} step={0.1} onChange={setPhaseRatio} />
                    <ParameterInput label="Rasio arus tanah" value={groundRatio} min={0.05} max={2} step={0.05} onChange={setGroundRatio} />
                  </div>
                  <div className="threshold-readout">
                    Fasa <strong>{analysis?.phaseThresholdAmps.toFixed(0) ?? Math.round(nominalCurrent * phaseRatio)} A</strong>
                    <span />
                    Tanah <strong>{analysis?.groundThresholdAmps.toFixed(0) ?? Math.round(nominalCurrent * groundRatio)} A</strong>
                  </div>
                </article>
              </section>

              <section className="panel sample-card" aria-label="Titik analisis">
                <div className="sample-title">
                  <span className="sample-icon">▥</span>
                  <div>
                    <div className="eyebrow">TITIK ANALISIS</div>
                    <strong>Pilih sampel</strong>
                  </div>
                </div>
                <div className="sample-controls">
                  <input
                    className="sample-slider"
                    aria-label="Indeks sampel"
                    type="range"
                    min={0}
                    max={Math.max(record.sampleCount - 1, 0)}
                    value={Math.min(sample, Math.max(record.sampleCount - 1, 0))}
                    onChange={(event) => setSample(Number(event.target.value))}
                  />
                  <input
                    className="sample-number"
                    aria-label="Nomor sampel"
                    type="number"
                    min={0}
                    max={Math.max(record.sampleCount - 1, 0)}
                    value={sample}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      if (Number.isFinite(next)) {
                        setSample(Math.max(0, Math.min(next, record.sampleCount - 1)));
                      }
                    }}
                  />
                  <span className="sample-time">
                    t = {(sample / record.sampleRateHz).toFixed(4)} s
                    <span className="meta-dot" />
                    Trigger @ {(record.triggerSampleIndex / record.sampleRateHz).toFixed(4)} s
                  </span>
                  <span className="sample-date">
                    {formatStationTime(
                      record.startEpochSecondsLocal + sample / record.sampleRateHz,
                      true,
                    )}
                  </span>
                  <button className="button-subtle" onClick={() => setSample(record.triggerSampleIndex)}>
                    Lompat ke trigger
                  </button>
                </div>
                <div className="sample-caption">
                  Magnitudo dihitung pada jendela satu siklus yang berakhir di sampel terpilih.
                </div>
              </section>

              <AnalysisFlowchart />

              <section className="result-grid" aria-label="Hasil analisis">
                <article className={`panel result-card ${analysis ? faultClass(analysis.severity) : ""}`}>
                  <div className="result-heading">
                    <span className="result-icon">✓</span>
                    <div>
                      <div className="eyebrow">HASIL KLASIFIKASI</div>
                      <h2>Klasifikasi gangguan</h2>
                    </div>
                  </div>
                  {analysis ? (
                    <>
                      <div className="fault-name">{analysis.faultType}</div>
                      <div className="result-support">
                        Sampel {sample.toLocaleString("id-ID")} · t = {(sample / record.sampleRateHz).toFixed(4)} s
                      </div>
                      <div className="result-note">
                        <span className="status-dot" />
                        {analysis.severity === "normal"
                          ? "Normal — tidak ada indikasi gangguan"
                          : analysis.severity === "danger"
                            ? "Gangguan terindikasi berat"
                            : "Indikasi berdasarkan ambang arus; bukan keputusan proteksi"}
                      </div>
                    </>
                  ) : (
                    <div className="result-placeholder">
                      {record.feeders.length ? "Menghitung hasil analisis..." : "Lengkapi channel feeder untuk memulai analisis."}
                    </div>
                  )}
                </article>

                <article className="panel result-card result-location">
                  <div className="result-heading">
                    <span className="result-icon location-icon">⌖</span>
                    <div>
                      <div className="eyebrow">ESTIMASI</div>
                      <h2>Lokasi gangguan</h2>
                    </div>
                  </div>
                  {analysis?.location ? (
                    <>
                      <div className="location-value">{analysis.location.distanceKm.toFixed(2)} <small>km</small></div>
                      <div className="result-support">{analysis.location.percentOfLine.toFixed(1)}% dari panjang saluran</div>
                      {analysis.location.outsideLine && (
                        <div className="location-warning">
                          Di luar rentang saluran — periksa parameter atau titik analisis.
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="result-placeholder">
                      {analysis?.locationMessage ?? (record.feeders.length ? "Menghitung estimasi lokasi..." : "Estimasi tersedia setelah feeder lengkap.")}
                    </div>
                  )}
                  <div className="result-note location-note">
                    Metode reaktansi satu sisi; tanpa kompensasi urutan-nol. Perkiraan awal.
                  </div>
                </article>
              </section>
            </div>
          ) : (
            <WaveformPage
              record={record}
              feeder={feeder}
              waveforms={waveforms}
              timeBounds={timeBounds}
              onBoundsChange={updateTimeBounds}
              onZoom={zoomAll}
              onResetZoom={() => setTimeBounds(null)}
              onSelectAnalysis={() => setActiveTab("analysis")}
            />
          )}
        </>
      )}
    </main>
  );
}

function ParameterInput({
  label,
  unit,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  unit?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="parameter-row">
      <span className="parameter-label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="parameter-value">
        <input
          type="number"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (Number.isFinite(next)) onChange(Math.max(min, Math.min(max, next)));
          }}
        />
        {unit && <span>{unit}</span>}
      </span>
    </label>
  );
}

function WaveformPage({
  record,
  feeder,
  waveforms,
  timeBounds,
  onBoundsChange,
  onZoom,
  onResetZoom,
  onSelectAnalysis,
}: {
  record: RecordSummary;
  feeder: FeederSummary | null;
  waveforms: WaveSeries[];
  timeBounds: TimeBounds;
  onBoundsChange: (bounds: [number, number]) => void;
  onZoom: (factor: number) => void;
  onResetZoom: () => void;
  onSelectAnalysis: () => void;
}) {
  if (!feeder) {
    return (
      <section className="page-content waveform-empty">
        <div className="panel empty-inline">
          <h2>Waveform belum tersedia</h2>
          <p>Rekaman harus memiliki channel analog lengkap untuk satu feeder.</p>
          <button className="button-subtle" onClick={onSelectAnalysis}>Kembali ke analisis</button>
        </div>
      </section>
    );
  }

  return (
    <section className="page-content waveform-page">
      <div className="waveform-toolbar">
        <div>
          <div className="eyebrow">REKAMAN WAVEFORM</div>
          <h1>{feeder.name}</h1>
          <p>
            Mulai rekam {formatStationTime(record.startEpochSecondsLocal, true)}
            <span className="meta-dot" />
            Trigger {formatStationTime(
              record.startEpochSecondsLocal + record.triggerSampleIndex / record.sampleRateHz,
              true,
            )}
          </p>
        </div>
        <div className="zoom-actions">
          <button className="button-subtle" onClick={() => onZoom(0.8)}>Zoom +</button>
          <button className="button-subtle" onClick={() => onZoom(1.25)}>Zoom −</button>
          <button className="button-subtle" onClick={onResetZoom}>Reset tampilan</button>
        </div>
      </div>
      {waveforms.length ? (
        <CombinedWaveformChart
          waveforms={waveforms}
          startEpoch={record.startEpochSecondsLocal}
          timeBounds={timeBounds}
          onBoundsChange={onBoundsChange}
        />
      ) : (
        <div className="panel loading-wave">Memuat waveform feeder...</div>
      )}
      <div className="waveform-hint">
        Scroll untuk zoom waktu · Seret grafik untuk menggeser · Rentang waktu tersinkron pada semua channel
      </div>
    </section>
  );
}

function CombinedWaveformChart({
  waveforms,
  startEpoch,
  timeBounds,
  onBoundsChange,
}: {
  waveforms: WaveSeries[];
  startEpoch: number;
  timeBounds: TimeBounds;
  onBoundsChange: (bounds: [number, number]) => void;
}) {
  return (
    <div className="waveform-stack">
      {waveforms.map((series, index) => (
        <WaveformPlot
          key={series.name}
          series={series}
          startEpoch={startEpoch}
          timeBounds={timeBounds}
          onBoundsChange={onBoundsChange}
          showXAxis={index === waveforms.length - 1}
        />
      ))}
    </div>
  );
}

function WaveformPlot({
  series,
  startEpoch,
  timeBounds,
  onBoundsChange,
  showXAxis,
}: {
  series: WaveSeries;
  startEpoch: number;
  timeBounds: TimeBounds;
  onBoundsChange: (bounds: [number, number]) => void;
  showXAxis: boolean;
}) {
  const chartRef = useRef<ChartJS<"line"> | null>(null);
  const color = channelColor(series.name);
  const duration = series.points.length
    ? series.points[series.points.length - 1].x
    : 0;
  const data = useMemo<ChartData<"line">>(() => ({
    datasets: [
      {
        label: series.name,
        data: series.points,
        borderColor: color,
        borderWidth: 1.35,
        pointRadius: 0,
        pointHitRadius: 6,
        tension: 0,
        parsing: false,
      },
      {
        label: "Batas minimum",
        data: [{ x: 0, y: series.min_value }, { x: duration, y: series.min_value }],
        borderColor: "#a9b5c5",
        borderWidth: 1,
        borderDash: [4, 5],
        pointRadius: 0,
        parsing: false,
      },
      {
        label: "Batas maksimum",
        data: [{ x: 0, y: series.max_value }, { x: duration, y: series.max_value }],
        borderColor: "#a9b5c5",
        borderWidth: 1,
        borderDash: [4, 5],
        pointRadius: 0,
        parsing: false,
      },
    ],
  }), [series, color, duration]);

  const options = useMemo<ChartOptions<"line">>(() => ({
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    normalized: true,
    interaction: { intersect: false, mode: "nearest", axis: "x" },
    plugins: {
      legend: { display: false },
      tooltip: {
        callbacks: {
          title: (items) => items[0]
            ? formatStationTime(startEpoch + Number(items[0].parsed.x) / 1000)
            : "",
          label: (context) => {
            const value = context.parsed.y;
            return `${series.name}: ${value === null ? "—" : value.toFixed(2)} ${series.unit}`;
          },
        },
      },
      zoom: {
        limits: { x: { min: 0, max: duration } },
        pan: {
          enabled: true,
          mode: "x",
          onPanComplete: ({ chart }) => {
            onBoundsChange([chart.scales.x.min, chart.scales.x.max]);
          },
        },
        zoom: {
          mode: "x",
          wheel: { enabled: true },
          pinch: { enabled: true },
          drag: { enabled: false },
          onZoomComplete: ({ chart }) => {
            onBoundsChange([chart.scales.x.min, chart.scales.x.max]);
          },
        },
      },
    },
    scales: {
      x: {
        type: "linear",
        display: showXAxis,
        min: timeBounds?.[0],
        max: timeBounds?.[1],
        grid: { color: "rgba(148, 163, 184, 0.12)" },
        ticks: {
          color: "#8f9db0",
          maxTicksLimit: 12,
          callback: (value) => formatStationTime(startEpoch + Number(value) / 1000),
        },
        title: { display: false },
      },
      y: {
        grid: { color: "rgba(148, 163, 184, 0.12)" },
        ticks: { color: "#8f9db0", maxTicksLimit: 4 },
        afterFit: (scale) => {
          scale.width = 62;
        },
      },
    },
  }), [duration, onBoundsChange, series.name, series.unit, startEpoch, timeBounds]);

  return (
    <article className="waveform-row" aria-label={`Waveform ${series.name}`}>
      <div className="waveform-label" style={{ color }}>
        <span className="waveform-color-dot" />
        <strong>{series.name}</strong>
        <span>{series.unit}</span>
      </div>
      <div className="waveform-chart">
        <Line ref={chartRef} data={data} options={options} />
      </div>
    </article>
  );
}

export default App;
