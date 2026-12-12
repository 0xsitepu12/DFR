import { useMemo, useState } from "react";
import type { ChartData, ChartOptions } from "chart.js";
import { Bar } from "react-chartjs-2";
import {
  GROUND_IN_MIN_DURATION_MS,
  GROUND_RISE_FACTOR,
  GROUND_RISE_FLOOR_RATIO,
  voltagePerUnit,
  type Criteria,
  type Criterion,
  type LightningActivity,
} from "./criteria";
import { BreakerNotes, BreakerRow } from "./BreakerTimeline";
import { channelColor, channelPrefix, formatNumber, formatStationTime } from "./formatters";
import { LightningToggle } from "./LightningToggle";
import { groundThresholdAmps, type AnalysisSettings } from "./settings";
import {
  CombinedWaveformChart,
  type DurationMarkers,
  type MarkerIndex,
  type TimeBounds,
} from "./WaveformChart";
import type {
  ChecklistMetrics,
  DigitalSignal,
  FeederSummary,
  HarmonicSpectrum,
  RecordSummary,
  WaveSeries,
} from "./types";

export function WaveformPage({
  record,
  feeder,
  waveforms,
  digitalSignals,
  digitalError,
  onFeederChange,
  metrics,
  metricsError,
  harmonics,
  harmonicsError,
  criteria,
  settings,
  lightningActivity,
  onLightningActivityChange,
  timeBounds,
  durationMarkers,
  onDurationMarkerChange,
  onBoundsChange,
  onOpenAnalysis,
}: {
  record: RecordSummary;
  feeder: FeederSummary | null;
  waveforms: WaveSeries[];
  /** Digital channels of every bay; null while they are read. */
  digitalSignals: DigitalSignal[] | null;
  digitalError: string;
  onFeederChange: (feederName: string) => void;
  metrics: ChecklistMetrics | null;
  metricsError: string;
  harmonics: HarmonicSpectrum | null;
  harmonicsError: string;
  criteria: Criteria;
  settings: AnalysisSettings;
  lightningActivity: LightningActivity;
  onLightningActivityChange: (value: LightningActivity) => void;
  timeBounds: TimeBounds;
  durationMarkers: DurationMarkers;
  onDurationMarkerChange: (index: MarkerIndex, value: number) => void;
  onBoundsChange: (bounds: [number, number]) => void;
  onOpenAnalysis: () => void;
}) {
  if (!feeder) {
    return (
      <section className="page-content waveform-empty">
        <div className="panel empty-inline">
          <h2>Waveform belum tersedia</h2>
          <p>Rekaman harus memiliki channel analog lengkap untuk satu feeder.</p>
          <button className="button-subtle" onClick={onOpenAnalysis}>Lihat detail di tab Analisis</button>
        </div>
      </section>
    );
  }

  return (
    <section className="page-content waveform-page" aria-labelledby="waveform-page-title">
      <header className="page-title-row">
        <h1 id="waveform-page-title">Grafik gelombang</h1>
        <p>
          {record.stationName} · feeder {feeder?.name ?? "—"} · trigger{" "}
          {formatStationTime(record.startEpochSecondsLocal + record.triggerSampleIndex / record.sampleRateHz, true)}
          {" "}· sumbu waktu dalam ms dari trigger
        </p>
        <BreakerNotes
          signals={digitalSignals}
          bay={feeder.name}
          record={record}
          onBayChange={onFeederChange}
        />
      </header>
      <div className="waveform-analysis-layout">
        <div className="waveform-main">
          {waveforms.length ? (
            <CombinedWaveformChart
              waveforms={waveforms}
              startEpoch={record.startEpochSecondsLocal}
              triggerMs={(record.triggerSampleIndex / record.sampleRateHz) * 1000}
              timeBounds={timeBounds}
              durationMarkers={durationMarkers}
              onDurationMarkerChange={onDurationMarkerChange}
              onBoundsChange={onBoundsChange}
            >
              <BreakerRow
                signals={digitalSignals}
                error={digitalError}
                bay={feeder.name}
                record={record}
                timeBounds={timeBounds}
                durationMarkers={durationMarkers}
              />
            </CombinedWaveformChart>
          ) : (
            <div className="panel loading-wave">Memuat waveform feeder…</div>
          )}
        </div>
        <div className="waveform-side-panels">
          <LightningIndicatorsPanel
            metrics={metrics}
            error={metricsError}
            criteria={criteria}
            settings={settings}
            lightningActivity={lightningActivity}
            onLightningActivityChange={onLightningActivityChange}
          />
          <HarmonicSpectrumPanel spectrum={harmonics} error={harmonicsError} />
        </div>
      </div>
    </section>
  );
}

/** Compact chart controls shown in the tab bar while the Grafik tab is open. */
export function WaveformToolbar({
  record,
  selectedFeederName,
  durationMarkers,
  onFeederChange,
  onZoom,
  onResetZoom,
  canZoomIn,
  canZoomOut,
}: {
  record: RecordSummary;
  selectedFeederName: string;
  durationMarkers: DurationMarkers;
  onFeederChange: (feederName: string) => void;
  onZoom: (factor: number) => void;
  onResetZoom: () => void;
  canZoomIn: boolean;
  /** Whether the charts are zoomed in, so zooming out or resetting does something. */
  canZoomOut: boolean;
}) {
  const triggerTime = formatStationTime(
    record.startEpochSecondsLocal + record.triggerSampleIndex / record.sampleRateHz,
    true,
  );

  return (
    <div className="tabbar-tools">
      {record.feeders.length > 1 ? (
        <select
          className="tabbar-feeder-select"
          aria-label="Pilih feeder"
          title={`Trigger ${triggerTime}`}
          value={selectedFeederName}
          onChange={(event) => onFeederChange(event.target.value)}
        >
          {record.feeders.map((item) => (
            <option key={item.name} value={item.name}>{item.name}</option>
          ))}
        </select>
      ) : (
        <strong className="tabbar-feeder-name" title={`Trigger ${triggerTime}`}>
          {selectedFeederName}
        </strong>
      )}
      <div className="duration-readout" aria-live="polite">
        <span className="duration-marker-label marker-start">
          Awal · {formatStationTime(record.startEpochSecondsLocal + durationMarkers[0] / 1000)}
        </span>
        <strong title="Selisih waktu antar penanda">Δt {formatNumber(durationMarkers[1] - durationMarkers[0], 1)} ms</strong>
        <span className="duration-marker-label marker-end">
          Akhir · {formatStationTime(record.startEpochSecondsLocal + durationMarkers[1] / 1000)}
        </span>
      </div>
      <button className="button-subtle tabbar-button" onClick={() => onZoom(0.8)} disabled={!canZoomIn} aria-label="Zoom in">Zoom +</button>
      <button className="button-subtle tabbar-button" onClick={() => onZoom(1.25)} disabled={!canZoomOut} aria-label="Zoom out">Zoom −</button>
      <button className="button-subtle tabbar-button" onClick={onResetZoom} disabled={!canZoomOut}>Reset zoom</button>
    </div>
  );
}

function LightningIndicatorsPanel({
  metrics,
  error,
  criteria,
  settings,
  lightningActivity,
  onLightningActivityChange,
}: {
  metrics: ChecklistMetrics | null;
  error: string;
  criteria: Criteria;
  settings: AnalysisSettings;
  lightningActivity: LightningActivity;
  onLightningActivityChange: (value: LightningActivity) => void;
}) {
  const groundThreshold = groundThresholdAmps(settings);
  const duration = criteria.groundDuration.duration;
  const unit = metrics?.ground.unit ?? "A";

  return (
    <section className="panel lightning-panel" aria-label="Indikator petir">
      <header className="lightning-header">
        <h2 title="IN, tegangan, dan ripple diukur pada rentang penanda; durasi IN dihitung dari seluruh rekaman.">
          Indikator petir
        </h2>
        <LightningToggle value={lightningActivity} onChange={onLightningActivityChange} />
      </header>

      {error && <p className="lightning-panel-message" role="status">{error}</p>}

      <dl className="lightning-list">
        <div
          className="lightning-item"
          title={`Puncak fundamental pada rentang penanda · ambang ${formatNumber(groundThreshold)} ${unit} (${formatNumber(settings.groundRatio * 100, 0)}% nominal)`}
        >
          <dt>Puncak IN</dt>
          <dd>{criteria.neutral.peakAmps === null ? "—" : `${formatNumber(criteria.neutral.peakAmps)} ${unit}`}</dd>
          <MeasurementStatus criterion={criteria.neutral} />
        </div>
        <div
          className="lightning-item lightning-subitem"
          title={`Siklus berturut-turut terpanjang di seluruh rekaman dengan IN ≥ ${formatNumber(duration?.thresholdAmps, 1)} ${unit} (${GROUND_RISE_FACTOR}× IN pra-trigger ${formatNumber(duration?.baselineAmps, 1)} ${unit}, minimal ${formatNumber(GROUND_RISE_FLOOR_RATIO * 100, 0)}% In), hanya saat ketiga arus fasa masih mengalir · syarat ≥${GROUND_IN_MIN_DURATION_MS} ms`}
        >
          <dt>Durasi IN naik</dt>
          <dd>{duration?.hasData ? `${formatNumber(duration.durationMs, 0)} ms` : "—"}</dd>
          <MeasurementStatus criterion={criteria.groundDuration} />
        </div>

        <div className="lightning-item" title="Tegangan RMS rentang penanda ÷ RMS satu siklus sebelum penanda awal">
          <dt>Tegangan (pu)</dt>
          <dd className="lightning-phases">
            {metrics && metrics.voltage.length > 0 ? metrics.voltage.map((channel) => (
              <span key={channel.name}>
                <i style={{ color: channelColor(channel.name) }}>{channelPrefix(channel.name)}</i>
                {formatNumber(voltagePerUnit(channel))}
              </span>
            )) : "—"}
          </dd>
          <span />
        </div>

        <div
          className="lightning-item"
          title={`Residu ÷ fundamental per fasa · ambang ${settings.rippleThresholdPercent}% · status Ya bila ketiga fasa melewati ambang pada siklus yang sama`}
        >
          <dt>Ripple ≥{settings.rippleThresholdPercent}%</dt>
          <dd className="lightning-phases">
            {metrics && metrics.voltage.length > 0 ? metrics.voltage.map((channel) => (
              <span
                key={channel.name}
                className={channel.ripplePercent !== null && channel.ripplePercent >= settings.rippleThresholdPercent ? "over" : ""}
              >
                <i style={{ color: channelColor(channel.name) }}>{channelPrefix(channel.name)}</i>
                {channel.ripplePercent === null ? "—" : `${formatNumber(channel.ripplePercent, 1)}%`}
              </span>
            )) : "—"}
          </dd>
          <MeasurementStatus criterion={criteria.ripple} />
        </div>
      </dl>
    </section>
  );
}

const STATUS_SHORT: Record<Criterion["state"], string> = { yes: "Ya", no: "Tidak", unknown: "—" };
const STATUS_LABELS: Record<Criterion["state"], string> = {
  yes: "Terpenuhi",
  no: "Tidak terpenuhi",
  unknown: "Data kurang",
};

function MeasurementStatus({ criterion }: { criterion: Criterion }) {
  return (
    <span
      className={`measurement-status ${criterion.state}`}
      title={`${STATUS_LABELS[criterion.state]} · ${criterion.requirement}`}
      aria-label={STATUS_LABELS[criterion.state]}
    >
      {STATUS_SHORT[criterion.state]}
    </span>
  );
}

function HarmonicSpectrumPanel({
  spectrum,
  error,
}: {
  spectrum: HarmonicSpectrum | null;
  error: string;
}) {
  const [signalType, setSignalType] = useState<"voltage" | "current">("voltage");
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
          labels: { color: "#555b63", boxWidth: 8, boxHeight: 8, font: { size: 11 } },
        },
        tooltip: {
          callbacks: {
            label: (context) =>
              `${context.dataset.label}: ${formatNumber(Number(context.parsed.y))}%`,
          },
        },
      },
      scales: {
        x: {
          title: { display: true, text: "Orde", color: "#555b63", font: { size: 11 } },
          ticks: { color: "#555b63", font: { size: 11 }, maxTicksLimit: 7, maxRotation: 0 },
          grid: { display: false },
        },
        y: {
          beginAtZero: true,
          title: { display: true, text: "% fund.", color: "#555b63", font: { size: 11 } },
          ticks: {
            color: "#555b63",
            font: { size: 11 },
            maxTicksLimit: 5,
            callback: (value) => `${value}%`,
          },
          grid: { color: "#e8ebef" },
        },
      },
    }),
    [],
  );

  return (
    <section className="panel harmonic-panel" aria-labelledby="harmonic-title">
      <header className="harmonic-heading">
        <div>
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
        <p className="harmonic-message" role="status">Menghitung spektrum harmonisa…</p>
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
                      <span className="waveform-color-dot" style={{ background: channelColor(channel.name) }} />
                      <span title={channel.name}>{channelPrefix(channel.name)}</span>
                      <strong>
                        {channel.thdPercent === null ? "—" : `${formatNumber(channel.thdPercent)}%`}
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

