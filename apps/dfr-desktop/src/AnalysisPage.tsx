import type { CauseLikelihood } from "./causeLikelihood";
import { formatLikelihood } from "./causeLikelihood";
import {
  HARMONIC_ORDER_THRESHOLD_PERCENT,
  THD_THRESHOLD_PERCENT,
  voltagePerUnit,
  type Criteria,
  type Criterion,
  type LightningActivity,
} from "./criteria";
import {
  CAUSE_LABELS,
  stateAlongPath,
  type DecisionKey,
  type FaultTree,
  type FlowElementState,
} from "./faultTree";
import {
  channelColor,
  channelPrefix,
  formatNumber,
  formatQuantity,
  formatSigned,
  formatStationTime,
} from "./formatters";
import { LightningToggle } from "./LightningToggle";
import { NumberInput } from "./NumberInput";
import {
  groundThresholdAmps,
  phaseThresholdAmps,
  residualCompensation,
  SETTING_FIELDS,
  type AnalysisSettings,
  type SettingKey,
} from "./settings";
import type { DurationMarkers } from "./WaveformChart";
import type {
  AnalysisSummary,
  ChannelRmsChange,
  ChecklistMetrics,
  HarmonicChannel,
  HarmonicSpectrum,
  RecordSummary,
} from "./types";
import { CycleTrendPanel, LineToLineVoltageChart } from "./CycleTrendPanel";
import "./AnalysisPage.css";

interface AnalysisPageProps {
  record: RecordSummary;
  selectedFeederName: string;
  onFeederChange: (feederName: string) => void;
  settings: AnalysisSettings;
  onSettingChange: (key: SettingKey, value: number) => void;
  lightningActivity: LightningActivity;
  onLightningActivityChange: (value: LightningActivity) => void;
  sample: number;
  onSampleChange: (sample: number) => void;
  durationMarkers: DurationMarkers;
  analysis: AnalysisSummary | null;
  metrics: ChecklistMetrics | null;
  metricsError: string;
  harmonics: HarmonicSpectrum | null;
  criteria: Criteria;
  tree: FaultTree;
  likelihood: CauseLikelihood | null;
}

/** One row per flowchart decision box, in flowchart order. */
export const DECISIONS: { key: DecisionKey; title: string; parts: (criteria: Criteria) => Criterion[] }[] = [
  { key: "change", title: "Perubahan arus dan tegangan", parts: (c) => [c.change] },
  { key: "neutral", title: "Arus netral (IN) terdeteksi", parts: (c) => [c.neutral] },
  { key: "lightning", title: "Aktivitas petir", parts: (c) => [c.lightning] },
  { key: "ripple", title: "Ripple tegangan tiga fasa", parts: (c) => [c.ripple] },
  { key: "groundRise", title: "Kenaikan IN dan tegangan fasa 0,6–0,9 pu", parts: (c) => [c.groundDuration, c.phaseVoltageSag] },
  { key: "brokenConductor", title: "Unbalance dan arus fasa turun mendekati nol", parts: (c) => [c.brokenConductor] },
  { key: "harmonics", title: "Harmonisa orde 2/4/6 dan THD", parts: (c) => [c.harmonics] },
  { key: "loading", title: "Beban pra-gangguan ≥ 80%", parts: (c) => [c.loading] },
];

export const HARMONIC_ORDERS = [2, 4, 6] as const;

export const SETTING_ORDER: SettingKey[] = [
  "lineLengthKm",
  "x1OhmPerKm",
  "x0OhmPerKm",
  "nominalCurrentAmps",
  "phaseRatio",
  "groundRatio",
  "changeThresholdPercent",
  "rippleThresholdPercent",
];

export function stateTag(state: FlowElementState) {
  if (state === "met") return { className: "yes", label: "Ya" };
  if (state === "not-met") return { className: "no", label: "Tidak" };
  if (state === "unknown") return { className: "unknown", label: "Data kurang" };
  return { className: "skipped", label: "Di luar jalur" };
}

export function AnalysisPage(props: AnalysisPageProps) {
  const feeder = props.record.feeders.find((item) => item.name === props.selectedFeederName) ?? null;
  return (
    <section className="page-content eng-page" aria-labelledby="eng-page-title">
      <TitleRow {...props} />
      <ControlBar {...props} />
      <ResultStrip {...props} />
      <CycleTrendPanel
        record={props.record}
        feeder={feeder}
        metrics={props.metrics}
        criteria={props.criteria}
        durationMarkers={props.durationMarkers}
      />
      <div className="eng-measurements-grid">
        <ChannelTable {...props} />
        <LineToLineVoltageChart
          record={props.record}
          feeder={feeder}
          metrics={props.metrics}
          durationMarkers={props.durationMarkers}
        />
      </div>
      <div className="eng-bottom">
        <DecisionTable {...props} />
        <CauseRanking {...props} />
      </div>
    </section>
  );
}

function TitleRow({ record, selectedFeederName }: AnalysisPageProps) {
  const triggerEpochSeconds =
    record.startEpochSecondsLocal + record.triggerSampleIndex / record.sampleRateHz;
  return (
    <header className="page-title-row">
      <h1 id="eng-page-title">Analisis gangguan</h1>
      <p>
        {record.stationName} · feeder {selectedFeederName || "—"} · trigger{" "}
        {formatStationTime(triggerEpochSeconds, true)}
      </p>
    </header>
  );
}

/** The values a setting works out to, shown beside its field: k0 and the pickups in amps. */
export function derivedSettingLabels(settings: AnalysisSettings): Partial<Record<SettingKey, string>> {
  return {
    x0OhmPerKm: `k0 ${formatNumber(residualCompensation(settings), 2)}`,
    phaseRatio: `${formatNumber(phaseThresholdAmps(settings), 0)} A`,
    groundRatio: `${formatNumber(groundThresholdAmps(settings), 0)} A`,
  };
}

function ControlBar({
  record,
  selectedFeederName,
  onFeederChange,
  settings,
  onSettingChange,
  lightningActivity,
  onLightningActivityChange,
  sample,
  onSampleChange,
  durationMarkers,
}: AnalysisPageProps) {
  const lastSample = Math.max(record.sampleCount - 1, 0);
  const derived = derivedSettingLabels(settings);
  const windowMs = durationMarkers[1] - durationMarkers[0];
  const cycleMs = 1000 / record.lineFrequencyHz;

  return (
    <section className="panel eng-controls" aria-label="Parameter analisis">
      <div className="eng-control-row">
        <label className="eng-field eng-field-feeder" title="Feeder (bay) yang dianalisis">
          <span className="eng-field-label">Feeder</span>
          {record.feeders.length > 0 ? (
            <select value={selectedFeederName} onChange={(event) => onFeederChange(event.target.value)}>
              {record.feeders.map((feeder) => (
                <option key={feeder.name} value={feeder.name}>{feeder.name}</option>
              ))}
            </select>
          ) : (
            <span className="eng-warning">
              Tidak lengkap:{" "}
              {record.incompleteFeeders.map((feeder) => `${feeder.name} (−${feeder.missing.join(", ")})`).join("; ") ||
                "periksa nama channel VR/VS/VT, IR/IS/IT, IN"}
            </span>
          )}
        </label>
        <span className="eng-divider" />
        {SETTING_ORDER.map((key) => {
          const field = SETTING_FIELDS[key];
          return (
            <label key={key} className="eng-field" title={field.hint}>
              <span className="eng-field-label">{field.label}</span>
              <NumberInput
                value={settings[key]}
                min={field.min}
                max={field.max}
                step={field.step}
                onCommit={(value) => onSettingChange(key, value)}
                aria-label={field.hint}
              />
              <span className="eng-field-unit">{field.unit}</span>
              {derived[key] && <span className="eng-field-derived">{derived[key]}</span>}
            </label>
          );
        })}
        <span className="eng-divider" />
        <span className="eng-field" title="Konfirmasi aktivitas petir saat gangguan (dari data petir atau laporan lapangan)">
          <span className="eng-field-label">Petir</span>
          <LightningToggle value={lightningActivity} onChange={onLightningActivityChange} />
        </span>
      </div>

      <div className="eng-control-row eng-sample-row">
        <label className="eng-field" title="Titik analisis untuk klasifikasi gangguan dan lokasi: satu siklus yang berakhir di sampel ini. Harmonisa (Hewan) dihitung pada rentang penanda.">
          <span className="eng-field-label">Sampel</span>
          <NumberInput
            className="eng-sample-number"
            value={sample}
            min={0}
            max={lastSample}
            step={1}
            onCommit={(value) => onSampleChange(Math.round(value))}
            aria-label="Nomor sampel"
          />
        </label>
        <input
          className="eng-sample-slider"
          type="range"
          aria-label="Geser titik analisis"
          min={0}
          max={lastSample}
          value={Math.min(sample, lastSample)}
          onChange={(event) => onSampleChange(Number(event.target.value))}
        />
        <span className="eng-readout">
          t <strong>{formatNumber(sample / record.sampleRateHz, 4)} s</strong>
        </span>
        <span className="eng-readout">
          {formatStationTime(record.startEpochSecondsLocal + sample / record.sampleRateHz, true)}
        </span>
        <button
          type="button"
          className="button-subtle eng-small-button"
          onClick={() => onSampleChange(record.triggerSampleIndex)}
        >
          Ke titik trigger
        </button>
        <span className="eng-divider" />
        <span className="eng-readout" title="Rentang penanda di tab Grafik; dipakai untuk RMS, ripple, dan harmonisa">
          Penanda <strong>{formatNumber(durationMarkers[0] / 1000, 4)}–{formatNumber(durationMarkers[1] / 1000, 4)} s</strong>
          {" "}· {formatNumber(windowMs, 1)} ms · {formatNumber(windowMs / cycleMs, 1)} siklus
        </span>
      </div>
    </section>
  );
}

/** The three answers of the analysis in one band; the full ranking sits further down. */
function ResultStrip({ analysis, record, tree, likelihood }: AnalysisPageProps) {
  const cause = tree.activeOutcome;
  const causePercent = cause ? likelihood?.percent[cause] : undefined;
  const location = analysis?.location;

  return (
    <section className="panel eng-result" aria-label="Hasil analisis">
      <div className="eng-result-item">
        <span className="eng-result-label">Jenis gangguan</span>
        <strong>{analysis?.faultType ?? (record.feeders.length ? "Menghitung…" : "—")}</strong>
      </div>
      <div className="eng-result-item">
        <span className="eng-result-label">Lokasi gangguan</span>
        {location ? (
          <strong>
            {formatNumber(location.distanceKm, 2)} km
            <small className={location.outsideLine ? "eng-warning" : undefined}>
              {formatNumber(location.percentOfLine, 1)}% saluran{location.outsideLine ? ", di luar saluran" : ""}
            </small>
            {location.residualCompensation !== null && (
              <small title="Arus loop fasa-tanah dikompensasi: I fasa + k0 × (IR + IS + IT)">
                k0 {formatNumber(location.residualCompensation, 2)}
              </small>
            )}
          </strong>
        ) : (
          <span className="eng-result-note">{analysis?.locationMessage ?? "—"}</span>
        )}
      </div>
      <div className="eng-result-item">
        <span className="eng-result-label">Penyebab (flowchart)</span>
        {cause ? (
          <strong>
            {CAUSE_LABELS[cause]}
            {causePercent !== undefined && <small>skor {formatLikelihood(causePercent)}</small>}
          </strong>
        ) : (
          <span className="eng-result-note">Belum dapat ditentukan: sebagian kriteria belum ada data</span>
        )}
      </div>
    </section>
  );
}

export function harmonicPercent(channel: HarmonicChannel | undefined, orders: number[], order: number) {
  const index = orders.indexOf(order);
  return channel && index >= 0 ? channel.harmonicPercent[index] : null;
}

export interface ChannelMeasurementRow {
  channel: ChannelRmsChange;
  perUnit: number | null;
  ripple: number | null;
  spectrum: HarmonicChannel | undefined;
}

/** VR, VS, VT, IR, IS, IT, then IN: one row per channel of the measurement table. */
export function channelMeasurementRows(
  metrics: ChecklistMetrics,
  harmonics: HarmonicSpectrum | null,
): ChannelMeasurementRow[] {
  return [
    ...metrics.voltage.map((channel, index) => ({
      channel,
      perUnit: voltagePerUnit(channel),
      ripple: channel.ripplePercent,
      spectrum: harmonics?.voltage[index],
    })),
    ...metrics.current.map((channel, index) => ({
      channel,
      perUnit: channel.baselineRms > Number.EPSILON ? channel.eventRms / channel.baselineRms : null,
      ripple: null,
      spectrum: harmonics?.current[index],
    })),
    { channel: metrics.ground, perUnit: null, ripple: null, spectrum: undefined },
  ];
}

function ChannelTable({ metrics, metricsError, harmonics, settings }: AnalysisPageProps) {
  if (!metrics) {
    return (
      <section className="panel eng-section">
        <h2 className="eng-section-title">Pengukuran per kanal</h2>
        <p className="eng-empty">{metricsError || "Mengukur kanal pada rentang marker..."}</p>
      </section>
    );
  }

  const orders = harmonics?.harmonicOrders ?? [];
  const rows = channelMeasurementRows(metrics, harmonics);
  const over = (value: number | null, threshold: number) =>
    value !== null && Number.isFinite(value) && value >= threshold ? "flag" : undefined;

  return (
    <section className="panel eng-section" aria-labelledby="eng-channel-title">
      <header className="eng-section-header">
        <h2 id="eng-channel-title" className="eng-section-title">Pengukuran per kanal</h2>
        <span className="eng-section-meta">
          Pra-gangguan: satu siklus sebelum penanda awal · Gangguan: rentang penanda · Sel berwarna: melewati ambang
        </span>
      </header>
      <div className="eng-table-wrap">
        <table className="eng-table">
          <thead>
            <tr>
              <th scope="col">Kanal</th>
              <th scope="col">RMS pra-gangguan</th>
              <th scope="col">RMS gangguan</th>
              <th scope="col">ΔRMS</th>
              <th scope="col">ΔRMS (%)</th>
              <th scope="col" title="RMS gangguan ÷ RMS pra-gangguan; untuk tegangan, ini nilai pu yang dipakai flowchart">Rasio (pu)</th>
              <th scope="col" title={`Residu ÷ fundamental, maksimum per siklus · ambang ${formatNumber(settings.rippleThresholdPercent, 1)}%`}>Ripple (%)</th>
              <th scope="col" title={`Ambang kriteria hewan ${THD_THRESHOLD_PERCENT}%`}>THD (%)</th>
              {HARMONIC_ORDERS.map((order) => (
                <th scope="col" key={order} title={`Persen terhadap fundamental · ambang kriteria hewan ${HARMONIC_ORDER_THRESHOLD_PERCENT}%`}>H{order} (%)</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ channel, perUnit, ripple, spectrum }) => (
              <tr key={channel.name}>
                <th scope="row">
                  <i className="eng-channel-dot" style={{ background: channelColor(channel.name) }} />
                  <span title={channel.name}>{channelPrefix(channel.name)}</span>
                </th>
                <td>{formatQuantity(channel.baselineRms, channel.unit)}</td>
                <td>{formatQuantity(channel.eventRms, channel.unit)}</td>
                <td>{channel.deltaRms > 0 ? "+" : ""}{formatQuantity(channel.deltaRms, channel.unit)}</td>
                <td className={over(channel.changePercent === null ? null : Math.abs(channel.changePercent), settings.changeThresholdPercent)}>
                  {formatSigned(channel.changePercent, 1)}
                </td>
                <td>{formatNumber(perUnit, 3)}</td>
                <td className={over(ripple, settings.rippleThresholdPercent)}>{formatNumber(ripple, 1)}</td>
                <td className={over(spectrum?.thdPercent ?? null, THD_THRESHOLD_PERCENT)}>
                  {formatNumber(spectrum?.thdPercent, 1)}
                </td>
                {HARMONIC_ORDERS.map((order) => {
                  const value = harmonicPercent(spectrum, orders, order);
                  return (
                    <td key={order} className={over(value, HARMONIC_ORDER_THRESHOLD_PERCENT)}>
                      {formatNumber(value, 1)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function DecisionTable({ criteria, tree, likelihood, metrics }: AnalysisPageProps) {
  return (
    <section className="panel eng-section" aria-labelledby="eng-decision-title">
      <header className="eng-section-header">
        <h2 id="eng-decision-title" className="eng-section-title">Evaluasi kriteria flowchart</h2>
        <span className="eng-section-meta">Urutan sesuai tab Alur analisis · baris redup berada di luar jalur</span>
      </header>
      <div className="eng-table-wrap">
        <table className="eng-table eng-decisions">
          <thead>
            <tr>
              <th scope="col">Kriteria</th>
              <th scope="col">Nilai terukur</th>
              <th scope="col">Syarat “Ya”</th>
              <th scope="col" title="Peluang “Ya” dihitung dari jarak nilai terukur ke ambang; tepat di ambang = 50%">Peluang Ya</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {DECISIONS.map(({ key, title, parts }) => {
              const state = stateAlongPath(tree.reach[key], tree.decisions[key]);
              const tag = stateTag(state);
              const chance = metrics && likelihood ? likelihood.decisions[key] : null;
              const criterionParts = parts(criteria);
              return (
                <tr key={key} data-state={state}>
                  <th scope="row">{title}</th>
                  <td>
                    {criterionParts.map((part) => (
                      <div key={part.label}>
                        {criterionParts.length > 1 && <span className="eng-part-label">{part.label}: </span>}
                        {part.measured}
                      </div>
                    ))}
                  </td>
                  <td className="eng-requirement">
                    {criterionParts.map((part) => <div key={part.label}>{part.requirement}</div>)}
                  </td>
                  <td>{chance === null ? "—" : formatLikelihood(chance * 100)}</td>
                  <td><span className={`eng-tag ${tag.className}`}>{tag.label}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function CauseRanking({ likelihood, tree, metrics }: AnalysisPageProps) {
  return (
    <section className="panel eng-section eng-cause-card" aria-labelledby="eng-cause-title">
      <header className="eng-section-header">
        <h2 id="eng-cause-title" className="eng-section-title">Kemungkinan penyebab</h2>
        <span className="eng-cause-source">
          <span aria-hidden="true" />
          Hasil flowchart
        </span>
      </header>
      {metrics && likelihood ? (
        <ol className="eng-causes">
          {likelihood.ranked.map((cause, index) => {
            const active = tree.activeOutcome === cause.key;
            const score = Math.max(0, Math.min(100, cause.percent));
            return (
              <li key={cause.key} data-active={active || undefined}>
                <span className="eng-cause-rank" aria-hidden="true">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span className="eng-cause-name">
                  {cause.label}
                  {active && <span className="eng-cause-status">Alur aktif</span>}
                </span>
                <span
                  className="eng-cause-bar"
                  role="progressbar"
                  aria-label={`Skor keyakinan aturan untuk ${cause.label}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={score}
                  aria-valuetext={formatLikelihood(cause.percent)}
                >
                  <i style={{ width: `${score}%` }} />
                </span>
                <span className="eng-cause-value">{formatLikelihood(cause.percent)}</span>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="eng-empty">Menunggu pengukuran.</p>
      )}
      <p className="eng-footnote">
        <strong>Catatan</strong>
        Indikasi berbasis ambang, bukan keputusan proteksi. Persentase adalah skor keyakinan
        aturan, bukan probabilitas statistik.
      </p>
    </section>
  );
}
