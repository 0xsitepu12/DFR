import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Chart as ChartJS,
  BarElement,
  CategoryScale,
  LinearScale,
  LineElement,
  PointElement,
  Tooltip,
  type ChartData,
  type ChartOptions,
  type Plugin,
} from "chart.js";
import { getRelativePosition } from "chart.js/helpers";
import zoomPlugin from "chartjs-plugin-zoom";
import { Bar, Line } from "react-chartjs-2";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  calculateChecklistRows,
  type ChecklistMeasurementRow,
  type LightningActivity,
} from "./checklist";
import { AnalysisFlowchart } from "./AnalysisFlowchart";
import type {
  AnalysisSummary,
  ChecklistMetrics,
  FeederSummary,
  HarmonicSpectrum,
  RecordSummary,
  WaveSeries,
} from "./types";
import "./App.css";

ChartJS.register(CategoryScale, LinearScale, BarElement, LineElement, PointElement, Tooltip, zoomPlugin);

type ActiveTab = "analysis" | "checklist" | "waveform" | "flowchart";
type TimeBounds = [number, number] | null;
type DurationMarkers = [number, number];
type MarkerIndex = 0 | 1;

const MARKER_COLORS = ["#1683c4", "#d17914"] as const;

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

function formatWaveformAxisValue(value: number) {
  const magnitude = Math.abs(value);
  const compactUnits = [
    { threshold: 1e12, divisor: 1e12, suffix: "T" },
    { threshold: 1e9, divisor: 1e9, suffix: "G" },
    { threshold: 1e6, divisor: 1e6, suffix: "M" },
    { threshold: 1e3, divisor: 1e3, suffix: "k" },
  ];
  const compactUnit = compactUnits.find(({ threshold }) => magnitude >= threshold);
  if (compactUnit) {
    const scaled = value / compactUnit.divisor;
    return `${scaled.toLocaleString("id-ID", { maximumFractionDigits: 1 })}${compactUnit.suffix}`;
  }
  return value.toLocaleString("id-ID", { maximumFractionDigits: 2 });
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
  const [checklistMetrics, setChecklistMetrics] = useState<ChecklistMetrics | null>(null);
  const [checklistMetricsError, setChecklistMetricsError] = useState("");
  const [changeThresholdPercent, setChangeThresholdPercent] = useState(10);
  const [rippleThresholdPercent, setRippleThresholdPercent] = useState(10);
  const [lightningActivity, setLightningActivity] = useState<LightningActivity>("unset");
  const [timeBounds, setTimeBounds] = useState<TimeBounds>(null);
  const [durationMarkers, setDurationMarkers] = useState<DurationMarkers>([0, 0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const feeder = useMemo(
    () => record?.feeders.find((item) => item.name === selectedFeeder) ?? null,
    [record, selectedFeeder],
  );
  const checklistRows = useMemo(() => {
    if (!record) return [];
    return calculateChecklistRows({
      metrics: checklistMetrics,
      metricsError: checklistMetricsError,
      hasFeeder: feeder !== null,
      lineFrequencyHz: record.lineFrequencyHz,
      sampleRateHz: record.sampleRateHz,
      changeThresholdPercent,
      rippleThresholdPercent,
      nominalCurrentAmps: nominalCurrent,
      groundThresholdAmps: nominalCurrent * groundRatio,
      lightningActivity,
    });
  }, [
    changeThresholdPercent,
    checklistMetrics,
    checklistMetricsError,
    feeder,
    groundRatio,
    lightningActivity,
    nominalCurrent,
    record,
    rippleThresholdPercent,
  ]);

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
      const durationMs = Math.max(0, (summary.sampleCount - 1) / summary.sampleRateHz * 1000);
      const triggerMs = summary.triggerSampleIndex / summary.sampleRateHz * 1000;
      setDurationMarkers([
        Math.max(0, triggerMs - 50),
        Math.min(durationMs, triggerMs + 50),
      ]);
      setRecord(summary);
      setSelectedFeeder(summary.feeders[0]?.name ?? "");
      setSample(summary.triggerSampleIndex);
      setLightningActivity("unset");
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
      setChecklistMetrics(null);
      setChecklistMetricsError("");
      return;
    }

    let active = true;
    const eventStartSample = Math.round(durationMarkers[0] * record.sampleRateHz / 1000);
    const eventEndSample = Math.round(durationMarkers[1] * record.sampleRateHz / 1000);
    setChecklistMetrics(null);
    setChecklistMetricsError("");

    invoke<ChecklistMetrics>("measure_checklist_signals", {
      feederName: selectedFeeder,
      eventStartSample,
      eventEndSample,
    })
      .then((result) => {
        if (active) setChecklistMetrics(result);
      })
      .catch((reason: unknown) => {
        if (active) setChecklistMetricsError(String(reason));
      });

    return () => {
      active = false;
    };
  }, [record, selectedFeeder, durationMarkers]);

  useEffect(() => {
    if (!record || !selectedFeeder) {
      setAnalysis(null);
      return;
    }
    setAnalysis(null);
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
          if (active) {
            setAnalysis(null);
            setError(String(reason));
          }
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
              className={activeTab === "checklist" ? "tab active" : "tab"}
              onClick={() => setActiveTab("checklist")}
            >
              <span className="tab-symbol">▤</span> Data pengukuran
            </button>
            <button
              className={activeTab === "waveform" ? "tab active" : "tab"}
              onClick={() => setActiveTab("waveform")}
            >
              <span className="tab-symbol">⌁</span> Grafik
            </button>
            <button
              className={activeTab === "flowchart" ? "tab active" : "tab"}
              onClick={() => setActiveTab("flowchart")}
            >
              <span className="tab-symbol" aria-hidden="true">◇</span> Alur analisis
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
                        Penyebab (kriteria flowchart): {analysis.cause}
                      </div>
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
          ) : activeTab === "waveform" ? (
            <WaveformPage
              record={record}
              analysis={analysis}
              sample={sample}
              metrics={checklistMetrics}
              metricsError={checklistMetricsError}
              measurementRows={checklistRows}
              feeder={feeder}
              waveforms={waveforms}
              timeBounds={timeBounds}
              durationMarkers={durationMarkers}
              onDurationMarkerChange={(index, value) => {
                setDurationMarkers((previous) =>
                  index === 0
                    ? [Math.min(value, previous[1]), previous[1]]
                    : [previous[0], Math.max(value, previous[0])],
                );
              }}
              onBoundsChange={updateTimeBounds}
              onZoom={zoomAll}
              onResetZoom={() => setTimeBounds(null)}
              onSelectAnalysis={() => setActiveTab("analysis")}
            />
          ) : activeTab === "flowchart" ? (
            <AnalysisFlowchart
              analysis={analysis}
              measurementRows={checklistRows}
              metrics={checklistMetrics}
              lightningActivity={lightningActivity}
              onLightningActivityChange={setLightningActivity}
              nominalCurrentAmps={nominalCurrent}
              sample={sample}
              sampleRateHz={record.sampleRateHz}
            />
          ) : (
            <ChecklistPage
              record={record}
              feeder={feeder}
              durationMarkers={durationMarkers}
              metrics={checklistMetrics}
              metricsError={checklistMetricsError}
              changeThresholdPercent={changeThresholdPercent}
              onChangeThresholdPercent={(value) =>
                setChangeThresholdPercent(Math.max(0.1, Math.min(100, value)))
              }
              rippleThresholdPercent={rippleThresholdPercent}
              onRippleThresholdPercentChange={(value) =>
                setRippleThresholdPercent(Math.max(0.1, Math.min(100, value)))
              }
              nominalCurrentAmps={nominalCurrent}
              groundThresholdAmps={nominalCurrent * groundRatio}
              lightningActivity={lightningActivity}
              onLightningActivityChange={setLightningActivity}
            />
          )}
        </>
      )}
    </main>
  );
}

function ChecklistPage({
  record,
  feeder,
  durationMarkers,
  metrics,
  metricsError,
  changeThresholdPercent,
  onChangeThresholdPercent,
  rippleThresholdPercent,
  onRippleThresholdPercentChange,
  nominalCurrentAmps,
  groundThresholdAmps,
  lightningActivity,
  onLightningActivityChange,
}: {
  record: RecordSummary;
  feeder: FeederSummary | null;
  durationMarkers: DurationMarkers;
  metrics: ChecklistMetrics | null;
  metricsError: string;
  changeThresholdPercent: number;
  onChangeThresholdPercent: (value: number) => void;
  rippleThresholdPercent: number;
  onRippleThresholdPercentChange: (value: number) => void;
  nominalCurrentAmps: number;
  groundThresholdAmps: number;
  lightningActivity: LightningActivity;
  onLightningActivityChange: (value: LightningActivity) => void;
}) {
  const rows = useMemo(
    () =>
      calculateChecklistRows({
        metrics,
        metricsError,
        hasFeeder: feeder !== null,
        lineFrequencyHz: record.lineFrequencyHz,
        sampleRateHz: record.sampleRateHz,
        changeThresholdPercent,
        rippleThresholdPercent,
        nominalCurrentAmps,
        groundThresholdAmps,
        lightningActivity,
      }),
    [
      changeThresholdPercent,
      feeder,
      groundThresholdAmps,
      lightningActivity,
      metrics,
      metricsError,
      nominalCurrentAmps,
      record.lineFrequencyHz,
      record.sampleRateHz,
      rippleThresholdPercent,
    ],
  );

  return (
    <section className="page-content checklist-page">
      <header className="checklist-heading">
        <div>
          <div className="eyebrow">DATA PENGUKURAN DFR</div>
          <h1>Hasil analisis rekaman</h1>
          <p>
            Nilai sebelum dan selama rentang kejadian, ripple tegangan, serta hasil kriteria lanjutan.
          </p>
        </div>
      </header>

      <div className="checklist-controls" aria-label="Ambang pengukuran">
        <span className="checklist-window">
          Feeder: {feeder?.name ?? "tidak tersedia"} · rentang{" "}
          {(durationMarkers[0] / 1000).toFixed(4)}–{(durationMarkers[1] / 1000).toFixed(4)} s
        </span>
        <label className="checklist-threshold">
          Ambang perubahan
          <span>
            <input
              type="number"
              min="0.1"
              max="100"
              step="0.1"
              value={changeThresholdPercent}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value) && value > 0) onChangeThresholdPercent(value);
              }}
            />
            %
          </span>
        </label>
        <label className="checklist-threshold">
          Ambang ripple
          <span>
            <input
              type="number"
              min="0.1"
              max="100"
              step="0.1"
              value={rippleThresholdPercent}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value) && value > 0) onRippleThresholdPercentChange(value);
              }}
            />
            %
          </span>
        </label>
      </div>

      <div className="checklist-table-wrap">
        <table className="checklist-table">
          <thead>
            <tr>
              <th scope="col">Analisis</th>
              <th scope="col">Fasa / parameter</th>
              <th scope="col">Sebelum rentang</th>
              <th scope="col">Saat rentang</th>
              <th scope="col">Selisih / hasil</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr className="checklist-row" key={row.key}>
                <th scope="row" className="checklist-analysis">{row.analysis}</th>
                <td className="checklist-criterion">{row.signal}</td>
                <td className="checklist-measurement">{row.before}</td>
                <td className="checklist-measurement">
                  {row.input === "lightning" ? (
                    <select
                      className="checklist-lightning-select"
                      aria-label="Aktivitas petir"
                      value={lightningActivity}
                      onChange={(event) => {
                        const value = event.target.value;
                        if (value === "unset" || value === "yes" || value === "no") {
                          onLightningActivityChange(value);
                        }
                      }}
                    >
                      <option value="unset">Belum diisi</option>
                      <option value="yes">Ya, ada</option>
                      <option value="no">Tidak ada</option>
                    </select>
                  ) : row.during}
                </td>
                <td className="checklist-result-detail">{row.result}</td>
                <td>
                  <span className={`checklist-result-status ${row.state}`} aria-live="polite">
                    {row.stateLabel}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="checklist-note">
        Ripple tiga fasa hanya terdeteksi bila seluruh fasa melewati ambang pada siklus yang sama.
        Spektrum harmonisa tersedia di tab Grafik; interpretasi kriteria harmonik tetap manual.
      </p>
    </section>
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
  analysis,
  sample,
  metrics,
  metricsError,
  measurementRows,
  feeder,
  waveforms,
  timeBounds,
  durationMarkers,
  onDurationMarkerChange,
  onBoundsChange,
  onZoom,
  onResetZoom,
  onSelectAnalysis,
}: {
  record: RecordSummary;
  analysis: AnalysisSummary | null;
  sample: number;
  metrics: ChecklistMetrics | null;
  metricsError: string;
  measurementRows: ChecklistMeasurementRow[];
  feeder: FeederSummary | null;
  waveforms: WaveSeries[];
  timeBounds: TimeBounds;
  durationMarkers: DurationMarkers;
  onDurationMarkerChange: (index: MarkerIndex, value: number) => void;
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
          <div className="duration-readout" aria-live="polite">
            <span className="duration-marker-label marker-start">
              Awal · {formatStationTime(record.startEpochSecondsLocal + durationMarkers[0] / 1000)}
            </span>
            <strong>{((durationMarkers[1] - durationMarkers[0]) / 1000).toFixed(3)} s</strong>
            <span className="duration-marker-label marker-end">
              Akhir · {formatStationTime(record.startEpochSecondsLocal + durationMarkers[1] / 1000)}
            </span>
          </div>
          <button className="button-subtle" onClick={() => onZoom(0.8)}>Zoom +</button>
          <button className="button-subtle" onClick={() => onZoom(1.25)}>Zoom −</button>
          <button className="button-subtle" onClick={onResetZoom}>Reset tampilan</button>
        </div>
      </div>
      <RecordingAnalysisSummary
        analysis={analysis}
        sample={sample}
        record={record}
      />
      <div className="waveform-analysis-layout">
        <div className="waveform-main">
          {waveforms.length ? (
            <CombinedWaveformChart
              waveforms={waveforms}
              startEpoch={record.startEpochSecondsLocal}
              timeBounds={timeBounds}
              durationMarkers={durationMarkers}
              onDurationMarkerChange={onDurationMarkerChange}
              onBoundsChange={onBoundsChange}
            />
          ) : (
            <div className="panel loading-wave">Memuat waveform feeder...</div>
          )}
          <div className="waveform-hint">
            Seret kedua garis warna untuk mengukur durasi · Scroll untuk zoom · Rentang waktu dan penanda tersinkron pada semua channel
          </div>
        </div>
        <div className="waveform-side-panels">
          <MeasurementDataPanel
            metrics={metrics}
            error={metricsError}
            rows={measurementRows}
          />
          <HarmonicSpectrumPanel
            record={record}
            feeder={feeder}
            durationMarkers={durationMarkers}
          />
        </div>
      </div>
    </section>
  );
}

function RecordingAnalysisSummary({
  analysis,
  sample,
  record,
}: {
  analysis: AnalysisSummary | null;
  sample: number;
  record: RecordSummary;
}) {
  const severityLabel =
    analysis?.severity === "danger"
      ? "Gangguan"
      : analysis?.severity === "warning"
        ? "Perlu ditinjau"
        : analysis
          ? "Normal"
          : "Menghitung";
  const location = analysis?.location
    ? `${analysis.location.distanceKm.toFixed(2)} km · ${analysis.location.percentOfLine.toFixed(1)}% saluran`
    : analysis?.locationMessage ?? "Menunggu hasil";

  return (
    <section className="panel waveform-analysis-summary" aria-label="Hasil analisa rekaman">
      <div className="waveform-analysis-main">
        <div className="eyebrow">POLA KELISTRIKAN</div>
        <strong>{analysis?.faultType ?? "Menghitung klasifikasi..."}</strong>
        <span>
          Penyebab (flowchart): {analysis?.cause ?? "Menganalisis penyebab..."}
        </span>
      </div>
      <span className={`waveform-analysis-status ${analysis?.severity ?? "pending"}`}>
        {severityLabel}
      </span>
      <div className="waveform-analysis-item">
        <span>Lokasi</span>
        <strong>{location}</strong>
      </div>
      <div className="waveform-analysis-item">
        <span>Titik</span>
        <strong>
          {sample.toLocaleString("id-ID")} · {(sample / record.sampleRateHz).toFixed(3)} s
        </strong>
      </div>
    </section>
  );
}

function MeasurementDataPanel({
  metrics,
  error,
  rows,
}: {
  metrics: ChecklistMetrics | null;
  error: string;
  rows: ChecklistMeasurementRow[];
}) {
  const rowsByKey = useMemo(() => new Map(rows.map((row) => [row.key, row])), [rows]);

  return (
    <section className="panel measurement-panel" aria-label="Data pengukuran">
      <header className="measurement-heading">
        <div className="eyebrow">DATA PENGUKURAN</div>
        <h2>Arus &amp; tegangan</h2>
        <p>Sebelum → saat rentang</p>
      </header>
      {error ? (
        <p className="measurement-message" role="status">{error}</p>
      ) : !metrics ? (
        <p className="measurement-message" role="status">Menghitung data pengukuran...</p>
      ) : (
        <div className="measurement-groups">
          <MeasurementGroup
            title="Tegangan RMS"
            channels={metrics.voltage}
            statusForChannel={(name) => rowsByKey.get(`Perubahan tegangan-${name}`)}
            rippleStatusForChannel={(name) => rowsByKey.get(`ripple-${name}`)}
            showRipple
          />
          <MeasurementGroup
            title="Arus RMS"
            channels={metrics.current}
            statusForChannel={(name) => rowsByKey.get(`Perubahan arus-${name}`)}
          />
          <MeasurementGroup
            title="Arus netral (IN)"
            channels={[metrics.ground]}
            statusForChannel={() => rowsByKey.get("neutral-current")}
          />
        </div>
      )}
    </section>
  );
}

function MeasurementGroup({
  title,
  channels,
  statusForChannel,
  rippleStatusForChannel,
  showRipple = false,
}: {
  title: string;
  channels: Array<{
    name: string;
    unit: string;
    baselineRms: number;
    eventRms: number;
    deltaRms: number;
    changePercent: number | null;
    ripplePercent?: number | null;
  }>;
  statusForChannel?: (channelName: string) => ChecklistMeasurementRow | undefined;
  rippleStatusForChannel?: (channelName: string) => ChecklistMeasurementRow | undefined;
  showRipple?: boolean;
}) {
  return (
    <section className="measurement-group">
      <h3>{title}</h3>
      {channels.map((channel) => {
        const changeStatus = statusForChannel?.(channel.name);
        const rippleStatus = rippleStatusForChannel?.(channel.name);

        return (
          <div className="measurement-reading" key={channel.name}>
            <div className="measurement-reading-content">
              <div className="measurement-reading-heading">
                <strong style={{ color: channelColor(channel.name) }}>{channel.name}</strong>
                <span title="Sebelum → saat">
                  {channel.baselineRms.toLocaleString("id-ID", { maximumFractionDigits: 1 })} → {channel.eventRms.toLocaleString("id-ID", { maximumFractionDigits: 1 })} {channel.unit}
                </span>
              </div>
              <div className="measurement-ripple">
                <span>
                  Δ {channel.deltaRms > 0 ? "+" : ""}
                  {channel.deltaRms.toLocaleString("id-ID", { maximumFractionDigits: 1 })} {channel.unit}
                  {channel.changePercent === null
                    ? ""
                    : ` (${channel.changePercent > 0 ? "+" : ""}${channel.changePercent.toLocaleString("id-ID", { maximumFractionDigits: 1 })}%)`}
                </span>
              </div>
              {showRipple && (
                <div className="measurement-ripple">
                  <span>
                    Ripple {channel.ripplePercent === null || channel.ripplePercent === undefined
                      ? "—"
                      : `${channel.ripplePercent.toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`}
                  </span>
                </div>
              )}
            </div>
            <div className="measurement-status-list">
              <MeasurementStatus row={changeStatus} />
              {showRipple && <MeasurementStatus row={rippleStatus} />}
            </div>
          </div>
        );
      })}
    </section>
  );
}

function MeasurementStatus({ row }: { row: ChecklistMeasurementRow | undefined }) {
  const icon = row?.state === "yes"
    ? "✓"
    : row?.state === "no"
      ? "×"
      : row?.state === "manual"
        ? "✎"
        : "—";

  return (
    <span
      className={`measurement-status ${row?.state ?? "unknown"}`}
      title={row?.stateLabel ?? "Status menunggu data"}
      aria-label={row?.stateLabel ?? "Status menunggu data"}
    >
      {icon}
    </span>
  );
}

function HarmonicSpectrumPanel({
  record,
  feeder,
  durationMarkers,
}: {
  record: RecordSummary;
  feeder: FeederSummary;
  durationMarkers: DurationMarkers;
}) {
  const [spectrum, setSpectrum] = useState<HarmonicSpectrum | null>(null);
  const [error, setError] = useState("");
  const [signalType, setSignalType] = useState<"voltage" | "current">("voltage");
  const eventStartSample = Math.round(durationMarkers[0] * record.sampleRateHz / 1000);
  const eventEndSample = Math.round(durationMarkers[1] * record.sampleRateHz / 1000);

  useEffect(() => {
    let active = true;
    setSpectrum(null);
    setError("");

    invoke<HarmonicSpectrum>("measure_harmonics", {
      feederName: feeder.name,
      eventStartSample,
      eventEndSample,
    })
      .then((result) => {
        if (active) setSpectrum(result);
      })
      .catch((reason: unknown) => {
        if (active) setError(String(reason));
      });

    return () => {
      active = false;
    };
  }, [eventEndSample, eventStartSample, feeder.name]);

  const channels = spectrum?.[signalType] ?? [];
  const chartData = useMemo<ChartData<"bar", (number | null)[], string>>(
    () => ({
      labels: (spectrum?.harmonicOrders ?? []).map((order) => `${order}`),
      datasets: channels.map((channel) => ({
        label: channel.name,
        data: channel.harmonicPercent,
        backgroundColor: channelColor(channel.name),
        borderRadius: 3,
        maxBarThickness: 18,
      })),
    }),
    [channels, spectrum?.harmonicOrders],
  );
  const chartOptions = useMemo<ChartOptions<"bar">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "bottom",
          labels: { color: "#53657a", boxWidth: 8, boxHeight: 8, font: { size: 9 } },
        },
        tooltip: {
          callbacks: {
            label: (context) =>
              `${context.dataset.label}: ${Number(context.parsed.y).toLocaleString("id-ID", {
                maximumFractionDigits: 2,
              })}%`,
          },
        },
      },
      scales: {
        x: {
          title: { display: true, text: "Orde", color: "#53657a", font: { size: 9 } },
          ticks: { color: "#53657a", font: { size: 9 }, maxTicksLimit: 7, maxRotation: 0 },
          grid: { display: false },
        },
        y: {
          beginAtZero: true,
          title: { display: true, text: "% fund.", color: "#53657a", font: { size: 9 } },
          ticks: {
            color: "#53657a",
            font: { size: 9 },
            maxTicksLimit: 5,
            callback: (value) => `${value}%`,
          },
          grid: { color: "rgba(80, 100, 120, 0.14)" },
        },
      },
    }),
    [],
  );

  return (
    <section className="panel harmonic-panel" aria-labelledby="harmonic-title">
      <header className="harmonic-heading">
        <div>
          <div className="eyebrow">SPEKTRUM FREKUENSI</div>
          <h2 id="harmonic-title">Harmonisa per fasa</h2>
          <p>Orde 2–10 relatif terhadap fundamental; THD dihitung dari orde yang ditampilkan.</p>
        </div>
        <div className="harmonic-signal-switch" role="group" aria-label="Pilih jenis sinyal harmonisa">
          <button
            type="button"
            className={signalType === "voltage" ? "active" : ""}
            aria-pressed={signalType === "voltage"}
            onClick={() => setSignalType("voltage")}
          >
            Tegangan
          </button>
          <button
            type="button"
            className={signalType === "current" ? "active" : ""}
            aria-pressed={signalType === "current"}
            onClick={() => setSignalType("current")}
          >
            Arus
          </button>
        </div>
      </header>

      {error ? (
        <p className="harmonic-message" role="status">{error}</p>
      ) : !spectrum ? (
        <p className="harmonic-message" role="status">Menghitung spektrum harmonisa dari sampel rekaman...</p>
      ) : (
        <>
          <div className="harmonic-thd-groups">
            {[
              { title: "THD tegangan", channels: spectrum.voltage },
              { title: "THD arus", channels: spectrum.current },
            ].map((group) => (
              <section className="harmonic-thd-group" aria-label={group.title} key={group.title}>
                <h3>{group.title}</h3>
                <div className="harmonic-thd-list">
                  {group.channels.map((channel) => (
                    <div className="harmonic-thd" key={channel.name}>
                      <span className="waveform-color-dot" style={{ color: channelColor(channel.name) }} />
                      <span>{channel.name}</span>
                      <strong>
                        {channel.thdPercent === null
                          ? "—"
                          : `${channel.thdPercent.toLocaleString("id-ID", { maximumFractionDigits: 2 })}%`}
                      </strong>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
          <div className="harmonic-chart">
            {channels.some((channel) => channel.thdPercent !== null) ? (
              <Bar data={chartData} options={chartOptions} />
            ) : (
              <p className="harmonic-message">
                Komponen fundamental tidak terdeteksi pada rentang ini; THD tidak dapat dihitung.
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function CombinedWaveformChart({
  waveforms,
  startEpoch,
  timeBounds,
  durationMarkers,
  onDurationMarkerChange,
  onBoundsChange,
}: {
  waveforms: WaveSeries[];
  startEpoch: number;
  timeBounds: TimeBounds;
  durationMarkers: DurationMarkers;
  onDurationMarkerChange: (index: MarkerIndex, value: number) => void;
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
          durationMarkers={durationMarkers}
          onDurationMarkerChange={onDurationMarkerChange}
          onBoundsChange={onBoundsChange}
          showXAxis={index === 0 || index === waveforms.length - 1}
          xAxisPosition={index === 0 ? "top" : "bottom"}
        />
      ))}
    </div>
  );
}

function WaveformPlot({
  series,
  startEpoch,
  timeBounds,
  durationMarkers,
  onDurationMarkerChange,
  onBoundsChange,
  showXAxis,
  xAxisPosition,
}: {
  series: WaveSeries;
  startEpoch: number;
  timeBounds: TimeBounds;
  durationMarkers: DurationMarkers;
  onDurationMarkerChange: (index: MarkerIndex, value: number) => void;
  onBoundsChange: (bounds: [number, number]) => void;
  showXAxis: boolean;
  xAxisPosition: "top" | "bottom";
}) {
  const chartRef = useRef<ChartJS<"line"> | null>(null);
  const durationMarkersRef = useRef(durationMarkers);
  durationMarkersRef.current = durationMarkers;
  const [draggingMarker, setDraggingMarker] = useState<MarkerIndex | null>(null);
  const color = channelColor(series.name);
  const duration = series.points.length
    ? series.points[series.points.length - 1].x
    : 0;
  const markerPlugin = useMemo<Plugin<"line">>(() => ({
    id: `duration-markers-${series.name}`,
    afterDatasetsDraw: (chart) => {
      const xScale = chart.scales.x;
      if (!xScale || !chart.chartArea) return;
      const { top, bottom, left, right } = chart.chartArea;
      const { ctx } = chart;

      for (const index of [0, 1] as const) {
        const value = durationMarkersRef.current[index];
        const x = xScale.getPixelForValue(value);
        if (x < left || x > right) continue;

        ctx.save();
        ctx.strokeStyle = MARKER_COLORS[index];
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, bottom);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = MARKER_COLORS[index];
        ctx.beginPath();
        ctx.arc(x, top + 5, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    },
  }), [series.name]);

  useEffect(() => {
    chartRef.current?.draw();
  }, [durationMarkers]);

  function pointerX(event: ReactPointerEvent<HTMLDivElement>) {
    const chart = chartRef.current;
    if (!chart) return null;
    return getRelativePosition(event.nativeEvent, chart).x;
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    const chart = chartRef.current;
    const x = pointerX(event);
    if (!chart || x === null) return;
    const firstDistance = Math.abs(chart.scales.x.getPixelForValue(durationMarkers[0]) - x);
    const secondDistance = Math.abs(chart.scales.x.getPixelForValue(durationMarkers[1]) - x);
    const nearest: MarkerIndex = firstDistance <= secondDistance ? 0 : 1;
    if (Math.min(firstDistance, secondDistance) > 14) return;

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraggingMarker(nearest === 0 ? 0 : 1);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const chart = chartRef.current;
    const x = pointerX(event);
    if (!chart || x === null) return;

    if (draggingMarker === null) {
      const firstDistance = Math.abs(chart.scales.x.getPixelForValue(durationMarkers[0]) - x);
      const secondDistance = Math.abs(chart.scales.x.getPixelForValue(durationMarkers[1]) - x);
      event.currentTarget.style.cursor =
        Math.min(firstDistance, secondDistance) <= 14 ? "ew-resize" : "";
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    const boundedX = Math.max(chart.chartArea.left, Math.min(chart.chartArea.right, x));
    const valueAtPixel = chart.scales.x.getValueForPixel(boundedX);
    if (valueAtPixel === undefined || !Number.isFinite(valueAtPixel)) return;
    const value = Math.max(0, Math.min(duration, valueAtPixel));
    onDurationMarkerChange(draggingMarker, value);
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (draggingMarker === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDraggingMarker(null);
  }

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
    layout: { padding: { top: 12, bottom: 12 } },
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
        position: xAxisPosition,
        display: true,
        min: timeBounds?.[0],
        max: timeBounds?.[1],
        grid: { color: "rgba(148, 163, 184, 0.12)" },
        ticks: {
          color: showXAxis ? "#8f9db0" : "rgba(0, 0, 0, 0)",
          maxTicksLimit: 12,
          callback: (value) => formatStationTime(startEpoch + Number(value) / 1000),
        },
        title: { display: false },
      },
      y: {
        grid: { color: "rgba(148, 163, 184, 0.12)" },
        grace: "8%",
        ticks: {
          color: "#8f9db0",
          maxTicksLimit: 2,
          autoSkip: true,
          padding: 2,
          font: { size: 8 },
          callback: (value) => formatWaveformAxisValue(Number(value)),
        },
        afterFit: (scale) => {
          scale.width = 38;
        },
      },
    },
  }), [duration, onBoundsChange, series.name, series.unit, showXAxis, startEpoch, timeBounds, xAxisPosition]);

  return (
    <article className="waveform-row" aria-label={`Waveform ${series.name}`}>
      <div className="waveform-label" style={{ color }}>
        <span className="waveform-color-dot" />
        <strong>{series.name}</strong>
        <span>{series.unit}</span>
      </div>
      <div
        className="waveform-chart"
        onPointerDownCapture={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <Line ref={chartRef} data={data} options={options} plugins={[markerPlugin]} />
      </div>
    </article>
  );
}

export default App;
