import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { calculateChecklistRows, type LightningActivity } from "./checklist";
import { AnalysisFlowchart } from "./AnalysisFlowchart";
import { causeLikelihood, formatLikelihood } from "./causeLikelihood";
import { ChecklistPage, ParameterInput } from "./ChecklistPage";
import { faultClass, formatStationTime } from "./formatters";
import type { DurationMarkers, TimeBounds } from "./WaveformChart";
import { WaveformPage, WaveformToolbar } from "./WaveformPage";
import type {
  AnalysisSummary,
  ChecklistMetrics,
  RecordSummary,
  WaveSeries,
} from "./types";
import "./App.css";

type ActiveTab = "analysis" | "checklist" | "waveform" | "flowchart";

function App() {
  const [record, setRecord] = useState<RecordSummary | null>(null);
  const [selectedFeeder, setSelectedFeeder] = useState("");
  const [activeTab, setActiveTab] = useState<ActiveTab>("waveform");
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
  const selectedFeederName = feeder?.name ?? selectedFeeder;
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

  const likelihood = useMemo(() => {
    if (!record) return null;
    return causeLikelihood({
      metrics: checklistMetrics,
      analysis,
      lightningActivity,
      changeThresholdPercent,
      rippleThresholdPercent,
      nominalCurrentAmps: nominalCurrent,
      groundThresholdAmps: nominalCurrent * groundRatio,
      sampleRateHz: record.sampleRateHz,
      lineFrequencyHz: record.lineFrequencyHz,
    });
  }, [
    analysis,
    changeThresholdPercent,
    checklistMetrics,
    groundRatio,
    lightningActivity,
    nominalCurrent,
    record,
    rippleThresholdPercent,
  ]);
  const likelySummary = likelihood?.ranked
    .filter((cause) => cause.percent >= 1)
    .slice(0, 3)
    .map((cause) => `${cause.label} ${formatLikelihood(cause.percent)}`)
    .join(" · ");

  function selectFeeder(feederName: string) {
    setSelectedFeeder(feederName);
    setWaveforms([]);
    setTimeBounds(null);
    setChecklistMetrics(null);
    setChecklistMetricsError("");
    setAnalysis(null);
  }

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
              className={activeTab === "waveform" ? "tab active" : "tab"}
              onClick={() => setActiveTab("waveform")}
            >
              <span className="tab-symbol">⌁</span> Grafik
            </button>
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
              className={activeTab === "flowchart" ? "tab active" : "tab"}
              onClick={() => setActiveTab("flowchart")}
            >
              <span className="tab-symbol" aria-hidden="true">◇</span> Alur analisis
            </button>
            {activeTab === "waveform" && feeder ? (
              <WaveformToolbar
                record={record}
                selectedFeederName={selectedFeederName}
                durationMarkers={durationMarkers}
                onFeederChange={selectFeeder}
                onZoom={zoomAll}
                onResetZoom={() => setTimeBounds(null)}
              />
            ) : (
              <div className="record-meta">
                <span>{record.lineFrequencyHz} Hz</span>
                <span className="meta-dot" />
                <span>{record.sampleRateHz.toLocaleString("id-ID")} Hz sampling</span>
                <span className="meta-dot" />
                <span>{record.channels.filter((channel) => !channel.digital).length} analog</span>
              </div>
            )}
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
                      onChange={(event) => selectFeeder(event.target.value)}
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
                        Kemungkinan penyebab: {checklistMetrics && likelySummary ? likelySummary : "menunggu pengukuran"}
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
              metrics={checklistMetrics}
              metricsError={checklistMetricsError}
              measurementRows={checklistRows}
              lightningActivity={lightningActivity}
              onLightningActivityChange={setLightningActivity}
              nominalCurrentAmps={nominalCurrent}
              groundThresholdAmps={nominalCurrent * groundRatio}
              rippleThresholdPercent={rippleThresholdPercent}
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
              onSelectAnalysis={() => setActiveTab("analysis")}
            />
          ) : activeTab === "flowchart" ? (
            <AnalysisFlowchart
              analysis={analysis}
              measurementRows={checklistRows}
              metrics={checklistMetrics}
              feederName={selectedFeederName}
              durationMarkers={durationMarkers}
              lightningActivity={lightningActivity}
              onLightningActivityChange={setLightningActivity}
              nominalCurrentAmps={nominalCurrent}
              groundThresholdAmps={nominalCurrent * groundRatio}
              rippleThresholdPercent={rippleThresholdPercent}
              sample={sample}
              sampleRateHz={record.sampleRateHz}
              likelihood={likelihood}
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

export default App;
