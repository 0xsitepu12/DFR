import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ChartData, ChartOptions } from "chart.js";
import { Bar } from "react-chartjs-2";
import type { ChecklistMeasurementRow } from "./checklist";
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

