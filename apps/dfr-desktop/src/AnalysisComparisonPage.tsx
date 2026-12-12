import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  LinearScale,
  Tooltip,
  type ChartData,
  type ChartOptions,
} from "chart.js";
import { Bar } from "react-chartjs-2";
import {
  evaluateComparison,
  measureRecordingForComparison,
  type BackendSettings,
  type ComparisonEvaluation,
  type ComparisonMeasurement,
} from "./analysisComparison";
import {
  channelMeasurementRows,
  DECISIONS,
  derivedSettingLabels,
  HARMONIC_ORDERS,
  harmonicPercent,
  SETTING_ORDER,
  stateTag,
} from "./AnalysisPage";
import { withRecording } from "./backendRecording";
import { formatLikelihood } from "./causeLikelihood";
import { ComparisonTrends, SideBadge, type SideLabel, type TrendSide } from "./ComparisonTrends";
import {
  HARMONIC_ORDER_THRESHOLD_PERCENT,
  THD_THRESHOLD_PERCENT,
  voltagePerUnit,
  type LightningActivity,
} from "./criteria";
import { CAUSE_LABELS, stateAlongPath, type CauseKey } from "./faultTree";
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
import { fileNameOf, recordingPathKey } from "./recentRecordings";
import { SETTING_FIELDS, type AnalysisSettings, type SettingKey } from "./settings";
import "./AnalysisPage.css";
import "./AnalysisComparisonPage.css";

ChartJS.register(BarElement, CategoryScale, LinearScale, Tooltip);

/** Wait this long after a parameter or feeder change before measuring again. */
const MEASURE_DEBOUNCE_MS = 250;

interface AnalysisComparisonPageProps {
  /** The two recordings, in the order they were picked. */
  paths: string[];
  settings: AnalysisSettings;
  onSettingChange: (key: SettingKey, value: number) => void;
  /** True while the backend is busy with these recordings, so nothing else loads one meanwhile. */
  onBusyChange: (busy: boolean) => void;
}

interface Side {
  label: SideLabel;
  path: string;
  measurement: ComparisonMeasurement;
  evaluation: ComparisonEvaluation;
  lightning: LightningActivity;
}

type Diff = { kind: "same" | "different" | "delta" | "none"; text: string };

function backendSettingsOf(settings: AnalysisSettings): BackendSettings {
  return {
    lineLengthKm: settings.lineLengthKm,
    x1OhmPerKm: settings.x1OhmPerKm,
    x0OhmPerKm: settings.x0OhmPerKm,
    nominalCurrentAmps: settings.nominalCurrentAmps,
    phaseRatio: settings.phaseRatio,
    groundRatio: settings.groundRatio,
  };
}

function textDiff(a: string, b: string): Diff {
  if (a === "—" && b === "—") return { kind: "none", text: "—" };
  return a === b ? { kind: "same", text: "Sama" } : { kind: "different", text: "Beda" };
}

function yesNo(value: boolean | null) {
  if (value === null) return "—";
  return value ? "Ya" : "Tidak";
}

export function AnalysisComparisonPage({
  paths,
  settings,
  onSettingChange,
  onBusyChange,
}: AnalysisComparisonPageProps) {
  const [swapped, setSwapped] = useState(false);
  const [feeders, setFeeders] = useState<Record<string, string>>({});
  const [lightning, setLightning] = useState<Record<string, LightningActivity>>({});
  const [measurements, setMeasurements] = useState<Record<string, ComparisonMeasurement>>({});
  const [loadingPath, setLoadingPath] = useState<string | null>(null);
  const [error, setError] = useState("");

  const ordered = swapped ? [paths[1], paths[0]] : [paths[0], paths[1]];
  const backendSettings = useMemo(
    () => backendSettingsOf(settings),
    // Only these six reach the backend; the thresholds of the criteria apply afterwards.
    [settings.lineLengthKm, settings.x1OhmPerKm, settings.x0OhmPerKm, settings.nominalCurrentAmps, settings.phaseRatio, settings.groundRatio],
  );
  const requestKey = JSON.stringify({ paths, feeders, backendSettings });

  // The backend holds one recording at a time: measurements run one after another, and a
  // newer request makes an older one stop before its next file.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(0);
  const cache = useRef(new Map<string, ComparisonMeasurement>());
  const busyChange = useRef(onBusyChange);
  busyChange.current = onBusyChange;

  useEffect(() => {
    const id = ++latest.current;
    const settingsKey = JSON.stringify(backendSettings);
    const timer = window.setTimeout(() => {
      queue.current = queue.current.then(async () => {
        if (id !== latest.current) return;
        busyChange.current(true);
        try {
          const next: Record<string, ComparisonMeasurement> = {};
          for (const path of paths) {
            if (id !== latest.current) return;
            const key = recordingPathKey(path);
            const feeder = feeders[key] ?? null;
            const cacheKey = `${key}|${feeder ?? ""}|${settingsKey}`;
            let measurement = cache.current.get(cacheKey);
            if (!measurement) {
              setLoadingPath(path);
              try {
                // Waits for any file being opened; a request dropped meanwhile loads nothing.
                const measured = await withRecording(() =>
                  id === latest.current
                    ? measureRecordingForComparison(path, backendSettings, feeder)
                    : Promise.resolve(null),
                );
                if (!measured) return;
                measurement = measured;
              } catch (reason) {
                throw new Error(`${fileNameOf(path)}: ${String(reason)}`);
              }
              cache.current.set(cacheKey, measurement);
            }
            next[key] = measurement;
          }
          if (id === latest.current) {
            setMeasurements(next);
            setError("");
          }
        } catch (reason) {
          if (id === latest.current) setError(String(reason));
        } finally {
          setLoadingPath(null);
          busyChange.current(false);
        }
      });
    }, MEASURE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
    // requestKey stands for paths, feeders and backendSettings.
  }, [requestKey]);

  // Leaving the page drops the measurements still waiting.
  useEffect(() => () => {
    latest.current += 1;
  }, []);

  const sides = useMemo(() => {
    const result: Side[] = [];
    ordered.forEach((path, index) => {
      const key = recordingPathKey(path ?? "");
      const measurement = measurements[key];
      if (!path || !measurement) return;
      const activity = lightning[key] ?? "unset";
      result.push({
        label: index === 0 ? "A" : "B",
        path,
        measurement,
        evaluation: evaluateComparison(measurement, settings, activity),
        lightning: activity,
      });
    });
    return result.length === 2 ? (result as [Side, Side]) : null;
    // ordered is derived from paths and swapped.
  }, [measurements, settings, lightning, swapped, paths]);

  const trendSides = useMemo<TrendSide[]>(
    () => sides?.map(({ label, measurement, evaluation }) => ({ label, measurement, evaluation })) ?? [],
    [sides],
  );

  const firstLoad = !sides;

  return (
    <section className="page-content eng-page cmp-page" aria-labelledby="comparison-title">
      <header className="page-title-row cmp-title-row">
        <h1 id="comparison-title">Bandingkan analisa</h1>
        <p>
          Dua rekaman dihitung ulang dengan parameter yang sama, di trigger masing-masing dengan penanda ±50 ms.
          Tidak disimpan ke Analisa OK.
        </p>
        <span className="cmp-title-actions">
          {loadingPath && !firstLoad && (
            <span className="cmp-status" role="status">Menghitung {fileNameOf(loadingPath)}…</span>
          )}
          <button
            type="button"
            className="button-subtle eng-small-button"
            onClick={() => setSwapped((value) => !value)}
            disabled={paths.length < 2}
            title="Tukar rekaman A dan B"
          >
            Tukar A ⇄ B
          </button>
        </span>
      </header>

      {error && (
        <div className="panel cmp-message" role="alert">
          <strong>Perbandingan gagal dihitung</strong>
          <span>{error}</span>
        </div>
      )}

      {firstLoad ? (
        !error && (
          <div className="panel cmp-message" role="status" aria-live="polite">
            <strong>{paths.length < 2 ? "Pilih dua file dari daftar Rekaman DFR." : "Menghitung analisa"}</strong>
            {loadingPath && <span>{fileNameOf(loadingPath)}</span>}
          </div>
        )
      ) : (
        <>
          <RecordPanel
            sides={sides}
            settings={settings}
            onSettingChange={onSettingChange}
            onFeederChange={(side, name) =>
              setFeeders((current) => ({ ...current, [recordingPathKey(side.path)]: name }))
            }
            onLightningChange={(side, value) =>
              setLightning((current) => ({ ...current, [recordingPathKey(side.path)]: value }))
            }
          />
          <div className="cmp-overview">
            <SummaryTable sides={sides} />
            <ComparisonTrends sides={trendSides} />
          </div>
          <div className="cmp-measurements">
            <ChannelComparison sides={sides} settings={settings} />
            <HarmonicComparison sides={sides} />
          </div>
          <div className="eng-bottom">
            <DecisionComparison sides={sides} />
            <CauseComparison sides={sides} />
          </div>
        </>
      )}
    </section>
  );
}

/** Both recordings, one line each, and the parameters they share. */
function RecordPanel({
  sides,
  settings,
  onSettingChange,
  onFeederChange,
  onLightningChange,
}: {
  sides: [Side, Side];
  settings: AnalysisSettings;
  onSettingChange: (key: SettingKey, value: number) => void;
  onFeederChange: (side: Side, name: string) => void;
  onLightningChange: (side: Side, value: LightningActivity) => void;
}) {
  const derived = derivedSettingLabels(settings);
  return (
    <section className="panel eng-controls cmp-records" aria-label="Rekaman dan parameter">
      <div className="eng-table-wrap">
        <table className="eng-table cmp-table cmp-record-table">
          <thead>
            <tr>
              <th scope="col">Rek.</th>
              <th scope="col" className="is-text">File</th>
              <th scope="col" className="is-text">Gardu</th>
              <th scope="col" className="is-text">Perangkat</th>
              <th scope="col" className="is-text">Trigger</th>
              <th scope="col">fs (Hz)</th>
              <th scope="col">f (Hz)</th>
              <th scope="col">Durasi (ms)</th>
              <th scope="col">Pra-trigger (ms)</th>
              <th scope="col" className="is-text">Feeder</th>
              <th scope="col" className="is-text">Petir</th>
            </tr>
          </thead>
          <tbody>
            {sides.map((side) => {
              const { record, feederName } = side.measurement;
              const triggerEpochSeconds = record.startEpochSecondsLocal + record.triggerSampleIndex / record.sampleRateHz;
              return (
                <tr key={side.label}>
                  <th scope="row"><SideBadge label={side.label} /></th>
                  <td className="is-text cmp-file" title={side.path}>{fileNameOf(side.path)}</td>
                  <td className="is-text">{record.stationName || "—"}</td>
                  <td className="is-text">{record.deviceName || "—"}</td>
                  <td className="is-text">{formatStationTime(triggerEpochSeconds, true)}</td>
                  <td>{formatNumber(record.sampleRateHz, 0)}</td>
                  <td>{formatNumber(record.lineFrequencyHz, 0)}</td>
                  <td>{formatNumber((record.sampleCount / record.sampleRateHz) * 1000, 0)}</td>
                  <td>{formatNumber((record.triggerSampleIndex / record.sampleRateHz) * 1000, 0)}</td>
                  <td className="is-text">
                    <label className="eng-field" title="Feeder (bay) yang dianalisis">
                      <select
                        value={feederName}
                        onChange={(event) => onFeederChange(side, event.target.value)}
                        aria-label={`Feeder rekaman ${side.label}`}
                      >
                        {record.feeders.map((feeder) => (
                          <option key={feeder.name} value={feeder.name}>{feeder.name}</option>
                        ))}
                      </select>
                    </label>
                  </td>
                  <td className="is-text" title="Konfirmasi aktivitas petir saat gangguan rekaman ini">
                    <LightningToggle value={side.lightning} onChange={(value) => onLightningChange(side, value)} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="eng-control-row">
        <span className="eng-field-label cmp-shared-label" title="Dipakai untuk kedua rekaman dan sama dengan tab Analisis">
          Parameter bersama
        </span>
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
      </div>
    </section>
  );
}

function SideHeaders({ sides, span = 1 }: { sides: [Side, Side]; span?: number }) {
  return (
    <>
      {sides.map((side) => (
        <th key={side.label} scope="col" colSpan={span} className="cmp-side-head" title={fileNameOf(side.path)}>
          <SideBadge label={side.label} />
        </th>
      ))}
    </>
  );
}

function DiffCell({ diff }: { diff: Diff }) {
  return <td className={`cmp-diff is-${diff.kind}`}>{diff.text}</td>;
}

type SummaryRow = { label: string; unit: string; hint?: string } & (
  | { kind: "text"; values: [string, string] }
  | {
    kind: "number";
    values: [number | null, number | null];
    digits: number;
    notes?: [string, string];
    /** A percentage already: Δ is shown in points, without a Δ % of it. */
    absoluteOnly?: boolean;
  }
);

function locationStatus(side: Side) {
  const { location, locationMessage } = side.measurement.classification;
  if (!location) return locationMessage ?? "—";
  return location.outsideLine ? "Di luar saluran" : "Dalam saluran";
}

function peakChannel(channels: { name: string; value: number | null }[], pick: "max" | "min") {
  const present = channels.filter((item): item is { name: string; value: number } => item.value !== null && Number.isFinite(item.value));
  if (present.length === 0) return { value: null, note: "" };
  const best = present.reduce((left, right) => (pick === "max" ? right.value > left.value : right.value < left.value) ? right : left);
  return { value: best.value, note: channelPrefix(best.name) };
}

function summaryGroups([a, b]: [Side, Side]): { title: string; rows: SummaryRow[] }[] {
  const both = <T,>(read: (side: Side) => T): [T, T] => [read(a), read(b)];
  const classification = (side: Side) => side.measurement.classification;
  const criteria = (side: Side) => side.evaluation.criteria;
  const activeScore = (side: Side) => {
    const cause = side.evaluation.tree.activeOutcome;
    return cause ? side.evaluation.likelihood.percent[cause] : null;
  };
  const rise = (side: Side) => criteria(side).groundDuration.duration;
  const peakCurrent = both((side) => peakChannel(side.measurement.metrics.current.map((channel) => ({ name: channel.name, value: channel.eventRms })), "max"));
  const lowestVoltage = both((side) => peakChannel(side.measurement.metrics.voltage.map((channel) => ({ name: channel.name, value: voltagePerUnit(channel) })), "min"));
  const ripple = both((side) => peakChannel(side.measurement.metrics.voltage.map((channel) => ({ name: channel.name, value: channel.ripplePercent })), "max"));
  const currentThd = both((side) => peakChannel(side.measurement.harmonics.current.map((channel) => ({ name: channel.name, value: channel.thdPercent })), "max"));
  const voltageThd = both((side) => peakChannel(side.measurement.harmonics.voltage.map((channel) => ({ name: channel.name, value: channel.thdPercent })), "max"));
  const number = (
    label: string,
    unit: string,
    digits: number,
    values: [number | null | undefined, number | null | undefined],
    hint?: string,
    notes?: [string, string],
    absoluteOnly = false,
  ): SummaryRow => ({
    kind: "number", label, unit, digits, hint, notes, absoluteOnly, values: [values[0] ?? null, values[1] ?? null],
  });
  const text = (label: string, values: [string, string], hint?: string): SummaryRow => ({ kind: "text", label, unit: "–", values, hint });

  return [
    {
      title: "Klasifikasi",
      rows: [
        text("Jenis gangguan", both((side) => classification(side).faultType)),
        text("Penyebab (flowchart)", both((side) => {
          const cause = side.evaluation.tree.activeOutcome;
          return cause ? CAUSE_LABELS[cause] : "Belum dapat ditentukan";
        })),
        number("Skor penyebab flowchart", "%", 1, both(activeScore), "Skor keyakinan aturan untuk penyebab di jalur aktif"),
        text("Fasa terganggu (cek hewan)", both((side) => {
          const name = classification(side).faultedCurrentChannel;
          return name ? channelPrefix(name) : "—";
        })),
        text("Kriteria hewan (harmonisa)", both((side) => yesNo(classification(side).animalCriteriaMet))),
      ],
    },
    {
      title: "Lokasi gangguan",
      rows: [
        number("Jarak dari gardu", "km", 2, both((side) => classification(side).location?.distanceKm), "Metode reaktansi satu-sisi"),
        number("Posisi pada saluran", "%", 1, both((side) => classification(side).location?.percentOfLine)),
        number("Faktor k0", "–", 2, both((side) => classification(side).location?.residualCompensation), "Hanya loop fasa-tanah: (X0 − X1) / (3·X1)"),
        text("Status", both(locationStatus)),
      ],
    },
    {
      title: "Arus (rentang penanda)",
      rows: [
        number("Arus fasa tertinggi", "A", 1, [peakCurrent[0].value, peakCurrent[1].value], "RMS gangguan", [peakCurrent[0].note, peakCurrent[1].note]),
        number("Puncak arus netral IN", "A", 1, both((side) => criteria(side).neutral.peakAmps)),
        number("Durasi kenaikan IN", "ms", 0, both((side) => (rise(side)?.hasData ? rise(side)?.durationMs : null))),
        number("Ambang kenaikan IN", "A", 1, both((side) => rise(side)?.thresholdAmps)),
        number("Unbalance arus tertinggi", "%", 1, both((side) => criteria(side).unbalance.maximumUnbalancePercent)),
        number("Beban pra-gangguan tertinggi", "% In", 1, both((side) => {
          const values = criteria(side).loading.loadPercentByPhase.filter((value) => Number.isFinite(value));
          return values.length > 0 ? Math.max(...values) : null;
        })),
      ],
    },
    {
      title: "Tegangan",
      rows: [
        number("Tegangan fasa terendah", "pu", 3, [lowestVoltage[0].value, lowestVoltage[1].value], "RMS gangguan ÷ RMS pra-gangguan", [lowestVoltage[0].note, lowestVoltage[1].note]),
        number("Ripple tegangan tertinggi", "%", 1, [ripple[0].value, ripple[1].value], "Residu ÷ fundamental", [ripple[0].note, ripple[1].note]),
      ],
    },
    {
      title: "Harmonisa",
      rows: [
        number("THD arus tertinggi", "%", 1, [currentThd[0].value, currentThd[1].value], "Seperti kolom THD tab Analisis", [currentThd[0].note, currentThd[1].note], true),
        number("THD tegangan tertinggi", "%", 1, [voltageThd[0].value, voltageThd[1].value], "Seperti kolom THD tab Analisis", [voltageThd[0].note, voltageThd[1].note], true),
      ],
    },
  ];
}

function SummaryTable({ sides }: { sides: [Side, Side] }) {
  const groups = summaryGroups(sides);
  return (
    <section className="panel eng-section" aria-labelledby="cmp-summary-title">
      <header className="eng-section-header">
        <h2 id="cmp-summary-title" className="eng-section-title">Ringkasan hasil</h2>
        <span className="eng-section-meta">Δ = B − A · Δ% terhadap A · baris bertanda: hasil A dan B berbeda</span>
      </header>
      <div className="eng-table-wrap cmp-summary-wrap">
        <table className="eng-table cmp-table cmp-summary">
          <thead>
            <tr>
              <th scope="col">Besaran</th>
              <th scope="col" className="is-text">Satuan</th>
              <SideHeaders sides={sides} />
              <th scope="col">Δ (B − A)</th>
              <th scope="col">Δ (%)</th>
            </tr>
          </thead>
          {groups.map((group) => (
            <tbody key={group.title}>
              <tr className="cmp-group">
                <th scope="colgroup" colSpan={6}>{group.title}</th>
              </tr>
              {group.rows.map((row) => {
                if (row.kind === "text") {
                  const diff = textDiff(row.values[0], row.values[1]);
                  return (
                    <tr key={row.label} data-different={diff.kind === "different" || undefined}>
                      <th scope="row" title={row.hint}>{row.label}</th>
                      <td className="is-text cmp-unit">{row.unit}</td>
                      <td className="is-text">{row.values[0]}</td>
                      <td className="is-text">{row.values[1]}</td>
                      <DiffCell diff={diff} />
                      <td className="cmp-diff is-none" />
                    </tr>
                  );
                }
                const [first, second] = row.values;
                const delta = first !== null && second !== null ? second - first : null;
                const relative = !row.absoluteOnly && delta !== null && first !== null && Math.abs(first) > 1e-9
                  ? (delta / Math.abs(first)) * 100
                  : null;
                return (
                  <tr key={row.label}>
                    <th scope="row" title={row.hint}>{row.label}</th>
                    <td className="is-text cmp-unit">{row.unit}</td>
                    {row.values.map((value, index) => (
                      <td key={index}>
                        {row.notes?.[index] && <small className="cmp-note">{row.notes[index]}</small>}
                        {formatNumber(value, row.digits)}
                      </td>
                    ))}
                    <td className={`cmp-diff ${delta === null ? "is-none" : "is-delta"}`}>{formatSigned(delta, row.digits)}</td>
                    <td className={`cmp-diff ${relative === null ? "is-none" : "is-delta"}`}>
                      {row.absoluteOnly ? "" : formatSigned(relative, 1)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
    </section>
  );
}

function ChannelComparison({ sides, settings }: { sides: [Side, Side]; settings: AnalysisSettings }) {
  const tables = sides.map((side) => ({
    side,
    rows: channelMeasurementRows(side.measurement.metrics, side.measurement.harmonics),
    orders: side.measurement.harmonics.harmonicOrders,
  }));
  const over = (value: number | null, threshold: number) =>
    value !== null && Number.isFinite(value) && value >= threshold ? "flag" : undefined;
  const count = Math.max(...tables.map((table) => table.rows.length));

  return (
    <section className="panel eng-section" aria-labelledby="cmp-channel-title">
      <header className="eng-section-header">
        <h2 id="cmp-channel-title" className="eng-section-title">Pengukuran per kanal</h2>
        <span className="eng-section-meta">
          Pra-gangguan: satu siklus sebelum penanda awal · Gangguan: rentang penanda · Sel berwarna: melewati ambang
        </span>
      </header>
      <div className="eng-table-wrap">
        <table className="eng-table cmp-table cmp-channels">
          <thead>
            <tr>
              <th scope="col">Kanal</th>
              <th scope="col">Rek.</th>
              <th scope="col">RMS pra-gangguan</th>
              <th scope="col">RMS gangguan</th>
              <th scope="col">ΔRMS</th>
              <th scope="col">ΔRMS (%)</th>
              <th scope="col" title="RMS gangguan ÷ RMS pra-gangguan">Rasio (pu)</th>
              <th scope="col" title={`Ambang ${formatNumber(settings.rippleThresholdPercent, 1)}%`}>Ripple (%)</th>
              <th scope="col" title={`Ambang kriteria hewan ${THD_THRESHOLD_PERCENT}%`}>THD (%)</th>
              {HARMONIC_ORDERS.map((order) => (
                <th scope="col" key={order} title={`Ambang kriteria hewan ${HARMONIC_ORDER_THRESHOLD_PERCENT}%`}>H{order} (%)</th>
              ))}
            </tr>
          </thead>
          {Array.from({ length: count }, (_, index) => {
            const label = channelPrefix(tables[0].rows[index]?.channel.name ?? tables[1].rows[index]?.channel.name ?? "");
            return (
              <tbody key={label || index} className="cmp-pair">
                {tables.map(({ side, rows, orders }, sideIndex) => {
                  const row = rows[index];
                  return (
                    <tr key={side.label}>
                      {sideIndex === 0 && (
                        <th scope="rowgroup" rowSpan={2}>
                          <i className="eng-channel-dot" style={{ background: channelColor(label) }} />
                          {label}
                        </th>
                      )}
                      <td className="cmp-row-side"><SideBadge label={side.label} /></td>
                      {!row ? (
                        <td colSpan={7 + HARMONIC_ORDERS.length}>—</td>
                      ) : (
                        <>
                          <td title={row.channel.name}>{formatQuantity(row.channel.baselineRms, row.channel.unit)}</td>
                          <td>{formatQuantity(row.channel.eventRms, row.channel.unit)}</td>
                          <td>{row.channel.deltaRms > 0 ? "+" : ""}{formatQuantity(row.channel.deltaRms, row.channel.unit)}</td>
                          <td className={over(row.channel.changePercent === null ? null : Math.abs(row.channel.changePercent), settings.changeThresholdPercent)}>
                            {formatSigned(row.channel.changePercent, 1)}
                          </td>
                          <td>{formatNumber(row.perUnit, 3)}</td>
                          <td className={over(row.ripple, settings.rippleThresholdPercent)}>{formatNumber(row.ripple, 1)}</td>
                          <td className={over(row.spectrum?.thdPercent ?? null, THD_THRESHOLD_PERCENT)}>
                            {formatNumber(row.spectrum?.thdPercent, 1)}
                          </td>
                          {HARMONIC_ORDERS.map((order) => {
                            const value = harmonicPercent(row.spectrum, orders, order);
                            return (
                              <td key={order} className={over(value, HARMONIC_ORDER_THRESHOLD_PERCENT)}>
                                {formatNumber(value, 1)}
                              </td>
                            );
                          })}
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            );
          })}
        </table>
      </div>
    </section>
  );
}

function DecisionComparison({ sides }: { sides: [Side, Side] }) {
  return (
    <section className="panel eng-section" aria-labelledby="cmp-decision-title">
      <header className="eng-section-header">
        <h2 id="cmp-decision-title" className="eng-section-title">Evaluasi kriteria flowchart</h2>
        <span className="eng-section-meta">Urutan sesuai tab Alur analisis · % = peluang “Ya” · baris bertanda: status A dan B berbeda</span>
      </header>
      <div className="eng-table-wrap">
        <table className="eng-table cmp-table cmp-decisions">
          <thead>
            <tr>
              <th scope="col">Kriteria</th>
              <th scope="col" className="is-text">Syarat “Ya”</th>
              {sides.map((side) => (
                <th key={side.label} scope="col" colSpan={2} className="is-text" title={fileNameOf(side.path)}>
                  <SideBadge label={side.label} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {DECISIONS.map(({ key, title, parts }) => {
              const cells = sides.map((side) => {
                const state = stateAlongPath(side.evaluation.tree.reach[key], side.evaluation.tree.decisions[key]);
                return {
                  side,
                  state,
                  tag: stateTag(state),
                  chance: side.evaluation.likelihood.decisions[key],
                  parts: parts(side.evaluation.criteria),
                };
              });
              const requirement = cells[0].parts.map((part) => part.requirement).join(" · ");
              return (
                <tr key={key} data-different={cells[0].state !== cells[1].state || undefined}>
                  <th scope="row">{title}</th>
                  <td className="is-text cmp-requirement">{requirement}</td>
                  {cells.map((cell) => (
                    <Fragment key={cell.side.label}>
                      <td className="is-text cmp-measured">
                        {cell.parts.map((part) => <div key={part.label}>{keepPairs(part.measured)}</div>)}
                      </td>
                      <td className="cmp-decision-state">
                        <span className={`eng-tag ${cell.tag.className}`}>{cell.tag.label}</span>
                        <small>{cell.chance === null ? "—" : formatLikelihood(cell.chance * 100)}</small>
                      </td>
                    </Fragment>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function CauseComparison({ sides }: { sides: [Side, Side] }) {
  const causes = (Object.keys(CAUSE_LABELS) as CauseKey[])
    .map((key) => ({
      key,
      label: CAUSE_LABELS[key],
      values: sides.map((side) => side.evaluation.likelihood.percent[key]),
    }))
    .sort((left, right) => Math.max(...right.values) - Math.max(...left.values));

  return (
    <section className="panel eng-section eng-cause-card cmp-cause-card" aria-labelledby="cmp-cause-title">
      <header className="eng-section-header">
        <h2 id="cmp-cause-title" className="eng-section-title">Kemungkinan penyebab</h2>
        <span className="eng-section-meta">Skor keyakinan aturan</span>
      </header>
      <div className="eng-table-wrap">
        <table className="eng-table cmp-table cmp-cause-table">
          <thead>
            <tr>
              <th scope="col">Penyebab</th>
              {sides.map((side) => (
                <th key={side.label} scope="col" className="is-text" title={fileNameOf(side.path)}>
                  <SideBadge label={side.label} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {causes.map((cause) => (
              <tr key={cause.key}>
                <th scope="row">{cause.label}</th>
                {sides.map((side, index) => {
                  const score = Math.max(0, Math.min(100, cause.values[index]));
                  const active = side.evaluation.tree.activeOutcome === cause.key;
                  return (
                    <td key={side.label} className={`is-text cmp-cause-cell is-${side.label.toLowerCase()}`} data-active={active || undefined}>
                      <span
                        className="cmp-cause-bar"
                        role="progressbar"
                        aria-label={`Skor ${cause.label} rekaman ${side.label}`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={score}
                        aria-valuetext={formatLikelihood(cause.values[index])}
                      >
                        <i style={{ width: `${score}%` }} />
                      </span>
                      <span className="cmp-cause-value">{formatLikelihood(cause.values[index])}</span>
                      {active && <span className="cmp-cause-active" title="Hasil jalur flowchart">Alur</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="eng-footnote">
        <strong>Catatan</strong>
        Indikasi berbasis ambang, bukan keputusan proteksi. Persentase adalah skor keyakinan aturan,
        bukan probabilitas statistik.
      </p>
    </section>
  );
}

/**
 * The harmonic panel of the Grafik tab for A and B side by side: THD per phase, then orders
 * 2–10 per phase. One Tegangan/Arus switch drives both, and both charts share their y axis.
 */
/** Keeps "T 11,4%" and "30,5 A" on one line where a measured value wraps. */
function keepPairs(text: string) {
  return text
    .replace(/\b(R|S|T|IN|IR|IS|IT) (?=[\d−+])/g, "$1 ")
    .replace(/(\d) (?=(?:A|kV|V|pu|ms)\b)/g, "$1 ");
}

/** Bars of one recording's spectrum, on a scale up to its own highest order. */
function harmonicOptions(peak: number): ChartOptions<"bar"> {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        callbacks: {
          label: (context) => `${context.dataset.label}: ${formatNumber(Number(context.parsed.y))}%`,
        },
      },
    },
    scales: {
      x: {
        ticks: { color: "#555b63", font: { size: 11 }, maxTicksLimit: 9, maxRotation: 0 },
        grid: { display: false },
      },
      y: {
        min: 0,
        suggestedMax: peak > 0 ? peak * 1.1 : 1,
        ticks: { color: "#555b63", font: { size: 11 }, maxTicksLimit: 5, callback: (value) => `${formatNumber(Number(value), 1)}%` },
        grid: { color: "#e8ebef" },
        afterFit: (scale) => {
          scale.width = 52;
        },
      },
    },
  };
}

function HarmonicComparison({ sides }: { sides: [Side, Side] }) {
  const [signalType, setSignalType] = useState<"voltage" | "current">("voltage");

  const view = useMemo(() => {
    const charts = sides.map((side) => {
      const spectrum = side.measurement.harmonics;
      const data: ChartData<"bar", (number | null)[], string> = {
        labels: spectrum.harmonicOrders.map((order) => `${order}`),
        datasets: spectrum[signalType].map((channel) => ({
          label: channelPrefix(channel.name),
          data: channel.harmonicPercent,
          backgroundColor: channelColor(channel.name),
          borderRadius: 3,
          maxBarThickness: 14,
        })),
      };
      // Each recording on its own scale, so a small spectrum is not flattened by a large one.
      const peak = Math.max(0, ...data.datasets.flatMap((dataset) =>
        dataset.data.filter((value): value is number => value !== null && Number.isFinite(value)),
      ));
      return { side, data, options: harmonicOptions(peak) };
    });
    return { charts };
  }, [sides, signalType]);


  return (
    <section className="panel eng-section cmp-harmonics" aria-labelledby="cmp-harmonic-title">
      <header className="eng-section-header">
        <h2 id="cmp-harmonic-title" className="eng-section-title">Harmonisa per fasa</h2>
        <div className="harmonic-signal-switch cmp-signal-switch" role="group" aria-label="Pilih jenis sinyal harmonisa">
          {(["voltage", "current"] as const).map((type) => (
            <button
              key={type}
              type="button"
              className={signalType === type ? "active" : ""}
              aria-pressed={signalType === type}
              onClick={() => setSignalType(type)}
            >
              {type === "voltage" ? "Tegangan" : "Arus"}
            </button>
          ))}
        </div>
      </header>
      <div className="cmp-harmonic-columns">
        {view.charts.map(({ side, data, options }) => {
          const spectrum = side.measurement.harmonics;
          return (
            <div key={side.label} className="cmp-harmonic-side" data-side={side.label}>
              <span title={fileNameOf(side.path)}>
                <SideBadge label={side.label} />
              </span>
              <div className="harmonic-thd-groups">
                {[
                  { title: "THD tegangan", channels: spectrum.voltage },
                  { title: "THD arus", channels: spectrum.current },
                ].map((group) => (
                  <section className="harmonic-thd-group" aria-label={`${group.title} rekaman ${side.label}`} key={group.title}>
                    <h3>{group.title}</h3>
                    <div className="harmonic-thd-list">
                      {group.channels.map((channel) => (
                        <div className="harmonic-thd" key={channel.name}>
                          <span className="waveform-color-dot" style={{ background: channelColor(channel.name) }} />
                          <span title={channel.name}>{channelPrefix(channel.name)}</span>
                          <strong>{channel.thdPercent === null ? "—" : `${formatNumber(channel.thdPercent)}%`}</strong>
                        </div>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
              <div className="harmonic-chart cmp-harmonic-chart">
                {spectrum[signalType].some((channel) => channel.thdPercent !== null) ? (
                  <Bar data={data} options={options} />
                ) : (
                  <p className="harmonic-message">Komponen fundamental tidak terdeteksi; THD tidak dapat dihitung.</p>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
