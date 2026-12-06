import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ChartData, ChartOptions } from "chart.js";
import { Bar } from "react-chartjs-2";
import {
  GROUND_IN_MIN_DURATION_MS,
  GROUND_IN_RANGE_PU,
  groundInRangeDuration,
  type ChecklistMeasurementRow,
  type LightningActivity,
} from "./checklist";
import { channelColor, formatStationTime } from "./formatters";
import {
  CombinedWaveformChart,
  type DurationMarkers,
  type MarkerIndex,
  type TimeBounds,
} from "./WaveformChart";
import type {
  ChecklistMetrics,
  FeederSummary,
  HarmonicSpectrum,
  RecordSummary,
  WaveSeries,
} from "./types";

export function WaveformPage({
  record,
  metrics,
  metricsError,
  measurementRows,
  lightningActivity,
  onLightningActivityChange,
  nominalCurrentAmps,
  groundThresholdAmps,
  rippleThresholdPercent,
  feeder,
  waveforms,
  timeBounds,
  durationMarkers,
  onDurationMarkerChange,
  onBoundsChange,
  onSelectAnalysis,
}: {
  record: RecordSummary;
  metrics: ChecklistMetrics | null;
  metricsError: string;
  measurementRows: ChecklistMeasurementRow[];
  lightningActivity: LightningActivity;
  onLightningActivityChange: (value: LightningActivity) => void;
  nominalCurrentAmps: number;
  groundThresholdAmps: number;
  rippleThresholdPercent: number;
  feeder: FeederSummary | null;
  waveforms: WaveSeries[];
  timeBounds: TimeBounds;
  durationMarkers: DurationMarkers;
  onDurationMarkerChange: (index: MarkerIndex, value: number) => void;
  onBoundsChange: (bounds: [number, number]) => void;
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
            sampleRateHz={record.sampleRateHz}
            lineFrequencyHz={record.lineFrequencyHz}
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

/** Compact chart controls shown in the tab bar while the Grafik tab is open. */
export function WaveformToolbar({
  record,
  selectedFeederName,
  durationMarkers,
  onFeederChange,
  onZoom,
  onResetZoom,
}: {
  record: RecordSummary;
  selectedFeederName: string;
  durationMarkers: DurationMarkers;
  onFeederChange: (feederName: string) => void;
  onZoom: (factor: number) => void;
  onResetZoom: () => void;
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
        <strong>{((durationMarkers[1] - durationMarkers[0]) / 1000).toFixed(3)} s</strong>
        <span className="duration-marker-label marker-end">
          Akhir · {formatStationTime(record.startEpochSecondsLocal + durationMarkers[1] / 1000)}
        </span>
      </div>
      <button className="button-subtle tabbar-button" onClick={() => onZoom(0.8)} aria-label="Zoom in">Zoom +</button>
      <button className="button-subtle tabbar-button" onClick={() => onZoom(1.25)} aria-label="Zoom out">Zoom −</button>
      <button className="button-subtle tabbar-button" onClick={onResetZoom}>Reset</button>
    </div>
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
  sampleRateHz,
  lineFrequencyHz,
}: {
  metrics: ChecklistMetrics | null;
  error: string;
  rows: ChecklistMeasurementRow[];
  lightningActivity: LightningActivity;
  onLightningActivityChange: (value: LightningActivity) => void;
  nominalCurrentAmps: number;
  groundThresholdAmps: number;
  rippleThresholdPercent: number;
  sampleRateHz: number;
  lineFrequencyHz: number;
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
  const groundDuration = metrics
    ? groundInRangeDuration(
      metrics,
      nominalCurrentAmps,
      groundThresholdAmps,
      sampleRateHz,
      lineFrequencyHz,
    )
    : null;

  const unit = metrics?.ground.unit ?? "A";
  const formatNumber = (value: number, digits = 2) =>
    value.toLocaleString("id-ID", { maximumFractionDigits: digits });
  const shortName = (name: string) => name.trim().split(/\s+/)[0];
  const rippleRow = rowsByKey.get("ripple-three-phase");

  return (
    <section className="panel lightning-panel" aria-label="Indikator petir">
      <header className="lightning-header">
        <h2 title="Nilai IN, tegangan dan ripple diukur pada rentang marker; durasi IN dihitung dari seluruh rekaman.">
          Indikator petir
        </h2>
        <div className="flowchart-lightning-options" role="group" aria-label="Aktivitas petir?">
          {([
            ["yes", "Ya"],
            ["no", "Tidak"],
            ["unset", "—"],
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              title={value === "unset" ? "Belum diisi" : `Aktivitas petir: ${label}`}
              aria-pressed={lightningActivity === value}
              onClick={() => onLightningActivityChange(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      {error && <p className="lightning-panel-message" role="status">{error}</p>}

      <dl className="lightning-list">
        <div
          className="lightning-item"
          title={`Puncak fundamental pada rentang marker · maks ${maximumGroundPu === null ? "—" : formatNumber(maximumGroundPu)} pu RMS · ambang ${formatNumber(groundThresholdAmps)} ${unit} (${formatNumber(groundThresholdAmps / nominalCurrentAmps * 100, 0)}% nominal)`}
        >
          <dt>IN puncak</dt>
          <dd>{maximumGroundMagnitude === null ? "—" : `${formatNumber(maximumGroundMagnitude)} ${unit}`}</dd>
          <MeasurementStatus row={rowsByKey.get("neutral-current")} />
        </div>
        <div
          className="lightning-item lightning-subitem"
          title="Siklus berturut-turut terpanjang di seluruh rekaman dengan puncak IN ≥ ambang"
        >
          <dt>Durasi ≥ {formatNumber(groundThresholdAmps, 0)} {unit}</dt>
          <dd>{groundDuration?.hasData ? `${formatNumber(groundDuration.presenceDurationMs, 0)} ms` : "—"}</dd>
          <span />
        </div>
        <div
          className="lightning-item lightning-subitem"
          title={`Siklus berturut-turut terpanjang di seluruh rekaman dengan IN ${GROUND_IN_RANGE_PU[0]}–${GROUND_IN_RANGE_PU[1]} pu nominal · syarat ≥${GROUND_IN_MIN_DURATION_MS} ms · IN maks ${groundDuration?.maximumPu == null ? "—" : formatNumber(groundDuration.maximumPu)} pu RMS`}
        >
          <dt>Durasi {formatNumber(GROUND_IN_RANGE_PU[0], 1)}–{formatNumber(GROUND_IN_RANGE_PU[1], 1)} pu</dt>
          <dd>{groundDuration?.hasData ? `${formatNumber(groundDuration.durationMs, 0)} ms` : "—"}</dd>
          <MeasurementStatus row={rowsByKey.get("ground-duration")} />
        </div>

        <div className="lightning-item" title="Tegangan RMS rentang marker ÷ RMS satu siklus sebelum marker awal">
          <dt>Tegangan pu</dt>
          <dd className="lightning-phases">
            {metrics && metrics.voltage.length > 0 ? metrics.voltage.map((channel) => {
              const perUnit = channel.baselineRms > Number.EPSILON
                ? channel.eventRms / channel.baselineRms
                : null;
              return (
                <span key={channel.name}>
                  <i style={{ color: channelColor(channel.name) }}>{shortName(channel.name)}</i>
                  {perUnit === null ? "—" : formatNumber(perUnit)}
                </span>
              );
            }) : "—"}
          </dd>
          <span />
        </div>

        <div
          className="lightning-item"
          title={`Residu ÷ fundamental per fasa · ambang ${rippleThresholdPercent}% · ✓ bila ketiga fasa melewati ambang pada siklus yang sama`}
        >
          <dt>Ripple ≥{rippleThresholdPercent}%</dt>
          <dd className="lightning-phases">
            {metrics && metrics.voltage.length > 0 ? metrics.voltage.map((channel) => (
              <span
                key={channel.name}
                className={rowsByKey.get(`ripple-${channel.name}`)?.state === "yes" ? "over" : ""}
              >
                <i style={{ color: channelColor(channel.name) }}>{shortName(channel.name)}</i>
                {channel.ripplePercent === null ? "—" : `${formatNumber(channel.ripplePercent, 1)}%`}
              </span>
            )) : "—"}
          </dd>
          <MeasurementStatus row={rippleRow} />
        </div>
      </dl>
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

