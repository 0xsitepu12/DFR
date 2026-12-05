import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ChartData, ChartOptions } from "chart.js";
import { Bar } from "react-chartjs-2";
import type { ChecklistMeasurementRow, LightningActivity } from "./checklist";
import { channelColor, formatStationTime } from "./formatters";
import {
  CombinedWaveformChart,
  type DurationMarkers,
  type MarkerIndex,
  type TimeBounds,
} from "./WaveformChart";
import type {
  AnalysisSummary,
  ChecklistMetrics,
  FeederSummary,
  HarmonicSpectrum,
  RecordSummary,
  WaveSeries,
} from "./types";

export function WaveformPage({
  record,
  analysis,
  sample,
  metrics,
  metricsError,
  measurementRows,
  lightningActivity,
  onLightningActivityChange,
  nominalCurrentAmps,
  groundThresholdAmps,
  rippleThresholdPercent,
  feeder,
  selectedFeederName,
  waveforms,
  timeBounds,
  durationMarkers,
  onDurationMarkerChange,
  onBoundsChange,
  onFeederChange,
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
  lightningActivity: LightningActivity;
  onLightningActivityChange: (value: LightningActivity) => void;
  nominalCurrentAmps: number;
  groundThresholdAmps: number;
  rippleThresholdPercent: number;
  feeder: FeederSummary | null;
  selectedFeederName: string;
  waveforms: WaveSeries[];
  timeBounds: TimeBounds;
  durationMarkers: DurationMarkers;
  onDurationMarkerChange: (index: MarkerIndex, value: number) => void;
  onBoundsChange: (bounds: [number, number]) => void;
  onFeederChange: (feederName: string) => void;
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
          <div className="waveform-feeder-title">
            {record.feeders.length > 1 ? (
              <select
                className="waveform-feeder-select"
                aria-label="Pilih feeder"
                value={selectedFeederName}
                onChange={(event) => onFeederChange(event.target.value)}
              >
                {record.feeders.map((item) => (
                  <option key={item.name} value={item.name}>{item.name}</option>
                ))}
              </select>
            ) : (
              <h1>{selectedFeederName}</h1>
            )}
          </div>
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
          <LightningIndicatorsPanel
            metrics={metrics}
            error={metricsError}
            rows={measurementRows}
            lightningActivity={lightningActivity}
            onLightningActivityChange={onLightningActivityChange}
            nominalCurrentAmps={nominalCurrentAmps}
            groundThresholdAmps={groundThresholdAmps}
            rippleThresholdPercent={rippleThresholdPercent}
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

function LightningIndicatorsPanel({
  metrics,
  error,
  rows,
  lightningActivity,
  onLightningActivityChange,
  nominalCurrentAmps,
  groundThresholdAmps,
  rippleThresholdPercent,
}: {
  metrics: ChecklistMetrics | null;
  error: string;
  rows: ChecklistMeasurementRow[];
  lightningActivity: LightningActivity;
  onLightningActivityChange: (value: LightningActivity) => void;
  nominalCurrentAmps: number;
  groundThresholdAmps: number;
  rippleThresholdPercent: number;
}) {
  const rowsByKey = useMemo(() => new Map(rows.map((row) => [row.key, row])), [rows]);
  const maximumGroundMagnitude = metrics?.groundFundamentalMagnitudeByCycle.reduce<number | null>(
    (maximum, value) => value === null ? maximum : Math.max(maximum ?? value, value),
    null,
  ) ?? null;
  const maximumGroundRms = metrics?.groundFundamentalRmsByCycle.reduce<number | null>(
    (maximum, value) => value === null ? maximum : Math.max(maximum ?? value, value),
    null,
  ) ?? null;
  const maximumGroundPu =
    maximumGroundRms === null || nominalCurrentAmps <= Number.EPSILON
      ? null
      : maximumGroundRms / nominalCurrentAmps;

  return (
    <section className="panel lightning-panel" aria-label="Indikator petir">
      <header className="lightning-panel-heading">
        <div className="eyebrow">INDIKATOR PETIR</div>
        <h2>Aktivitas · IN · ripple</h2>
        <p>Pengukuran pada rentang marker terpilih</p>
      </header>
      <label className="lightning-activity-control">
        <span>Aktivitas petir?</span>
        <select
          className="checklist-lightning-select"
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
      </label>
      {error && <p className="lightning-panel-message" role="status">{error}</p>}
      <div className="lightning-indicators">
        <section className="lightning-indicator">
          <div className="lightning-indicator-heading">
            <strong>Nilai IN</strong>
            <MeasurementStatus row={rowsByKey.get("neutral-current")} />
          </div>
          <div className="lightning-indicator-value">
            {maximumGroundMagnitude === null
              ? "—"
              : `${maximumGroundMagnitude.toLocaleString("id-ID", { maximumFractionDigits: 2 })} ${metrics?.ground.unit ?? ""}`}
          </div>
          <p>
            Puncak fundamental · maks {maximumGroundPu === null
              ? "—"
              : `${maximumGroundPu.toLocaleString("id-ID", { maximumFractionDigits: 2 })} pu RMS`}
            {" "}· ambang {groundThresholdAmps.toLocaleString("id-ID", { maximumFractionDigits: 2 })} {metrics?.ground.unit ?? "A"}
            {" "}({(groundThresholdAmps / nominalCurrentAmps * 100).toLocaleString("id-ID", { maximumFractionDigits: 0 })}% nominal)
          </p>
        </section>
        <section className="lightning-indicator">
          <div className="lightning-indicator-heading">
            <strong>Tegangan fasa (pu / baseline)</strong>
          </div>
          <div className="lightning-voltage-pu-list">
            {metrics && metrics.voltage.length > 0 ? metrics.voltage.map((channel) => {
              const perUnit = channel.baselineRms > Number.EPSILON
                ? channel.eventRms / channel.baselineRms
                : null;
              return (
                <div className="lightning-voltage-pu-row" key={channel.name}>
                  <span style={{ color: channelColor(channel.name) }}>{channel.name}</span>
                  <strong>
                    {perUnit === null
                      ? "— pu"
                      : `${perUnit.toLocaleString("id-ID", { maximumFractionDigits: 2 })} pu`}
                  </strong>
                </div>
              );
            }) : (
              <p className="lightning-panel-message" role="status">
                {error || "Menghitung nilai tegangan..."}
              </p>
            )}
          </div>
        </section>
        <section className="lightning-indicator">
          <div className="lightning-indicator-heading">
            <strong>Ripple tegangan</strong>
            <MeasurementStatus row={rowsByKey.get("ripple-three-phase")} />
          </div>
          <div className="lightning-ripple-list">
            {metrics && metrics.voltage.length > 0 ? metrics.voltage.map((channel) => (
              <div className="lightning-ripple-row" key={channel.name}>
                <span style={{ color: channelColor(channel.name) }}>{channel.name}</span>
                <strong>
                  {channel.ripplePercent === null
                    ? "—"
                    : `${channel.ripplePercent.toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`}
                </strong>
                <MeasurementStatus row={rowsByKey.get(`ripple-${channel.name}`)} />
              </div>
            )) : (
              <p className="lightning-panel-message" role="status">
                {error || "Menghitung nilai ripple..."}
              </p>
            )}
          </div>
          <p>Residu/fundamental · ambang {rippleThresholdPercent}% per fasa</p>
        </section>
      </div>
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

