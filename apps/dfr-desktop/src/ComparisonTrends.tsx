import { useMemo, useState } from "react";
import type { ChartData, ChartOptions, Plugin } from "chart.js";
import { Line } from "react-chartjs-2";
import type { ComparisonEvaluation, ComparisonMeasurement } from "./analysisComparison";
import { median, PHASE_VOLTAGE_RANGE_PU } from "./criteria";
import {
  bandsPlugin,
  baseOptions,
  CURRENT_FLOOR_AMPS,
  MIN_VISIBLE_CYCLES,
  TREND_AFTER_TRIGGER_MS,
  ZoomButtons,
  type Band,
} from "./CycleTrendPanel";
import { channelColor, formatNumber } from "./formatters";
import { fileNameOf } from "./recentRecordings";

const GRID = "#e8ebef";
const TICK = "#6b7079";
const ZONE = "rgba(2, 132, 199, 0.12)";
const MARKER = "#6b7079";
const ZOOM_STEP = 2;

export type SideLabel = "A" | "B";

export interface TrendSide {
  label: SideLabel;
  measurement: ComparisonMeasurement;
  evaluation: ComparisonEvaluation;
}

type Point = { x: number; y: number | null };
type Series = { prefix: string; color: string; points: Point[] };

interface SideTrend {
  label: SideLabel;
  path: string;
  /** Per-cycle values per series, already scaled to the chart's unit. */
  currents: Series[];
  ground: Series;
  voltages: Series[];
  lineToLine: Series[];
  start: number;
  end: number;
  markers: [number, number];
  groundThreshold: number | null;
  lineToLineBaselineKv: number | null;
}

function sideTrend({ label, measurement, evaluation }: TrendSide): SideTrend | null {
  const { record, metrics, feederName, durationMarkers } = measurement;
  const feeder = record.feeders.find((item) => item.name === feederName);
  const cycleCount = metrics.groundFundamentalRmsByCycleFullRecord.length;
  if (!feeder || cycleCount === 0) return null;

  const samplesPerCycle = Math.round(record.sampleRateHz / record.lineFrequencyHz);
  const cycleMs = (samplesPerCycle / record.sampleRateHz) * 1000;
  const triggerMs = (record.triggerSampleIndex / record.sampleRateHz) * 1000;
  const preTriggerCycles = Math.floor(record.triggerSampleIndex / Math.max(1, samplesPerCycle));
  const endMs = Math.min(cycleCount * cycleMs, triggerMs + TREND_AFTER_TRIGGER_MS);
  const shownCycles = Math.min(cycleCount, Math.ceil(endMs / cycleMs));
  const points = (values: (number | null)[], map: (value: number) => number | null = (value) => value) =>
    values.slice(0, shownCycles).map((value, cycle) => ({
      x: (cycle + 0.5) * cycleMs - triggerMs,
      y: value === null ? null : map(value),
    }));

  const currentNames = [feeder.ir, feeder.is, feeder.it];
  const voltageNames = [feeder.vr, feeder.vs, feeder.vt];
  const lineToLineValues = metrics.lineToLineVoltageFundamentalRmsByCycleFullRecord;
  const lineToLineBaseline = median(
    lineToLineValues.flatMap((values) => values.slice(0, preTriggerCycles)),
  );
  const rise = evaluation.criteria.groundDuration.duration;

  return {
    label,
    path: measurement.path,
    currents: metrics.currentFundamentalRmsByCycleFullRecord.map((values, index) => ({
      prefix: ["IR", "IS", "IT"][index],
      color: channelColor(currentNames[index]),
      points: points(values, (value) => Math.max(CURRENT_FLOOR_AMPS, value)),
    })),
    ground: {
      prefix: "IN",
      color: channelColor(feeder.ground),
      points: points(metrics.groundFundamentalRmsByCycleFullRecord),
    },
    voltages: metrics.voltageFundamentalRmsByCycleFullRecord.map((values, index) => {
      const reference = median(values.slice(0, preTriggerCycles));
      return {
        prefix: ["VR", "VS", "VT"][index],
        color: channelColor(voltageNames[index]),
        points: points(values, (value) =>
          reference === null || reference <= Number.EPSILON ? null : value / reference,
        ),
      };
    }),
    lineToLine: lineToLineValues.map((values, index) => ({
      prefix: ["VRS", "VST", "VTR"][index],
      color: channelColor(voltageNames[index]),
      points: points(values, (value) => value / 1000),
    })),
    // The axis starts where the trace does: the centre of the first cycle.
    start: 0.5 * cycleMs - triggerMs,
    end: endMs - triggerMs,
    markers: [durationMarkers[0] - triggerMs, durationMarkers[1] - triggerMs],
    groundThreshold: rise?.thresholdAmps ?? null,
    lineToLineBaselineKv: lineToLineBaseline === null ? null : lineToLineBaseline / 1000,
  };
}

function lineData(series: Series[], bold = false): ChartData<"line", Point[]> {
  return {
    datasets: series.map((item) => ({
      label: item.prefix,
      borderColor: item.color,
      backgroundColor: item.color,
      borderWidth: bold ? 2 : 1.4,
      data: item.points,
    })),
  };
}

type YScale = NonNullable<NonNullable<ChartOptions<"line">["scales"]>["y"]>;

/** The y axis of a trend: fixed 44 px wide so the charts line up. */
function yAxis(options: ChartOptions<"line">, y: YScale): ChartOptions<"line"> {
  return {
    ...options,
    scales: {
      ...options.scales,
      y: {
        ...y,
        grid: { color: GRID },
        afterFit: (scale) => {
          scale.width = 44;
        },
      },
    },
  };
}

function maxOf(series: Series[]) {
  return Math.max(0, ...series.flatMap((item) =>
    item.points.map((point) => point.y).filter((value): value is number => value !== null),
  ));
}

/** A round axis top at or above the value: 1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8 times a power of ten. */
function niceCeil(value: number) {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((item) => value / power <= item + 1e-9) ?? 10;
  return step * power;
}

/** The smallest value drawn, or the floor when there is none. */
function minOf(series: Series[]) {
  const values = series.flatMap((item) =>
    item.points.map((point) => point.y).filter((value): value is number => value !== null && value > 0),
  );
  return values.length > 0 ? Math.min(...values) : CURRENT_FLOOR_AMPS;
}

/** One quantity, drawn once per recording, each on its own value axis. */
interface Quantity {
  key: string;
  title: string;
  options: (trend: SideTrend) => ChartOptions<"line">;
  series: (trend: SideTrend) => Series[];
  bold?: boolean;
  bands: (trend: SideTrend) => Band[];
}

/**
 * Per-cycle trends of the two recordings: A's four charts down one column, B's down the
 * next. Each chart scales its values to its own recording, so a small fault is not flattened
 * by a large one; time counts from each recording's own trigger.
 */
export function ComparisonTrends({ sides }: { sides: TrendSide[] }) {
  const view = useMemo(() => {
    const trends = sides.map(sideTrend).filter((trend): trend is SideTrend => trend !== null);
    if (trends.length === 0) return null;
    const range: [number, number] = [
      Math.min(...trends.map((trend) => trend.start)),
      Math.max(...trends.map((trend) => trend.end)),
    ];
    const markerLines = (trend: SideTrend): Band[] => trend.markers.map((ms) => ({
      axis: "x" as const,
      from: ms,
      to: ms,
      color: MARKER,
      dashed: true,
    }));
    const unit = (digits: number, suffix: string) => (value: number) => `${formatNumber(value, digits)} ${suffix}`;

    const quantities: Quantity[] = [
      {
        key: "current",
        title: "Arus fasa (A)",
        options: (trend) => yAxis(baseOptions(unit(1, "A"), ...range), {
          type: "logarithmic",
          // The decades this recording's currents span, with room above and below.
          min: Math.max(CURRENT_FLOOR_AMPS, 10 ** Math.floor(Math.log10(minOf(trend.currents) / 1.5))),
          max: 10 ** Math.ceil(Math.log10(Math.max(CURRENT_FLOOR_AMPS * 10, maxOf(trend.currents) * 1.5))),
          ticks: {
            color: TICK,
            font: { size: 11 },
            callback: (value) => {
              const numeric = Number(value);
              const exponent = Math.log10(numeric);
              if (Math.abs(exponent - Math.round(exponent)) > 1e-9) return "";
              return numeric >= 1000 ? `${formatNumber(numeric / 1000, 0)}k` : formatNumber(numeric, 0);
            },
          },
        }),
        series: (trend) => trend.currents,
        bands: () => [],
      },
      {
        key: "ground",
        title: "Arus netral (A)",
        options: (trend) => yAxis(baseOptions(unit(1, "A"), ...range), {
          type: "linear",
          min: 0,
          max: niceCeil(Math.max(maxOf([trend.ground]) * 1.05, (trend.groundThreshold ?? 0) * 1.5, 1)),
          ticks: { color: TICK, font: { size: 11 }, maxTicksLimit: 7, callback: (value) => formatNumber(Number(value), 0) },
        }),
        series: (trend) => [trend.ground],
        bold: true,
        bands: (trend) =>
          trend.groundThreshold === null
            ? []
            : [{ axis: "y", from: trend.groundThreshold, to: trend.groundThreshold, color: trend.ground.color, dashed: true }],
      },
      {
        key: "voltage",
        title: "Tegangan fasa (pu)",
        options: (trend) => yAxis(baseOptions(unit(2, "pu"), ...range), {
          type: "linear",
          min: 0,
          max: Math.max(1.2, Math.ceil(maxOf(trend.voltages) * 10) / 10),
          ticks: { color: TICK, font: { size: 11 }, stepSize: 0.2, callback: (value) => formatNumber(Number(value), 1) },
        }),
        series: (trend) => trend.voltages,
        bands: () => [{ axis: "y", from: PHASE_VOLTAGE_RANGE_PU[0], to: PHASE_VOLTAGE_RANGE_PU[1], color: ZONE }],
      },
      {
        key: "line",
        title: "Tegangan antar-fasa (kV)",
        options: (trend) => yAxis(baseOptions(unit(1, "kV"), ...range), {
          type: "linear",
          min: 0,
          max: Math.max(
            10,
            Math.ceil(Math.max(maxOf(trend.lineToLine), trend.lineToLineBaselineKv ?? 0) * 1.1 / 10) * 10,
          ),
          ticks: { color: TICK, font: { size: 11 }, maxTicksLimit: 7, callback: (value) => formatNumber(Number(value), 0) },
        }),
        series: (trend) => trend.lineToLine,
        bands: (trend) =>
          trend.lineToLineBaselineKv === null
            ? []
            : [{ axis: "y", from: trend.lineToLineBaselineKv, to: trend.lineToLineBaselineKv, color: TICK, dashed: true }],
      },
    ];

    return {
      trends,
      range,
      rows: quantities.map((quantity) => ({
        ...quantity,
        cells: trends.map((trend) => ({
          trend,
          base: quantity.options(trend),
          data: lineData(quantity.series(trend), quantity.bold),
          plugins: [bandsPlugin([...quantity.bands(trend), ...markerLines(trend)])] as Plugin<"line">[],
          phases: quantity.series(trend),
        })),
      })),
    };
  }, [sides]);

  // One window for every chart, so a zoom keeps A and B lined up.
  const [zoom, setZoom] = useState<{ view: typeof view; range: [number, number] } | null>(null);
  const visible = view && zoom?.view === view ? zoom.range : view?.range ?? null;
  const shortestCycleMs = Math.min(
    ...sides.map(({ measurement: { record } }) =>
      Math.round(record.sampleRateHz / record.lineFrequencyHz) / record.sampleRateHz * 1000,
    ),
  );
  const fullSpan = view ? view.range[1] - view.range[0] : 0;
  const minSpan = Math.min(fullSpan, MIN_VISIBLE_CYCLES * shortestCycleMs);
  const canZoomIn = visible !== null && visible[1] - visible[0] > minSpan + 1e-6;
  const canZoomOut = visible !== null && visible[1] - visible[0] < fullSpan - 1e-6;

  function zoomBy(factor: number) {
    if (!view || !visible) return;
    const [fullMin, fullMax] = view.range;
    const [min, max] = visible;
    // Both recordings line up at their triggers, so the zoom centres there while it is in view.
    const centre = min < 0 && max > 0 ? 0 : (min + max) / 2;
    const span = Math.min(fullSpan, Math.max(minSpan, (max - min) * factor));
    if (span >= fullSpan - 1e-6) {
      setZoom(null);
      return;
    }
    const start = Math.min(Math.max(centre - span / 2, fullMin), fullMax - span);
    setZoom({ view, range: [start, start + span] });
  }

  // Each chart shows its own recording's span; a zoom narrows both to the same window, cut
  // to what each recording holds.
  const zoomed = view && zoom?.view === view ? zoom.range : null;
  const rows = useMemo(() => {
    if (!view) return null;
    return view.rows.map((row, index) => ({
      ...row,
      // Every chart in a column shares the time axis, so only the bottom row labels it.
      last: index === view.rows.length - 1,
      cells: row.cells.map((cell) => {
        const min = zoomed ? Math.max(zoomed[0], cell.trend.start) : cell.trend.start;
        const max = zoomed ? Math.min(zoomed[1], cell.trend.end) : cell.trend.end;
        const [from, to] = max > min ? [min, max] : [cell.trend.start, cell.trend.end];
        const x = cell.base.scales?.x;
        const label = x?.ticks?.callback;
        return {
          ...cell,
          options: {
            ...cell.base,
            scales: {
              ...cell.base.scales,
              x: {
                ...x,
                min: from,
                max: to,
                ticks: {
                  ...x?.ticks,
                  display: index === view.rows.length - 1,
                  // The end labels stay inside the plot, so it is as wide as the rows above.
                  align: "inner",
                  // The narrow columns read "+100", the unit sits in the header.
                  callback(value, tick, ticks) {
                    const text = label?.call(this, value, tick, ticks);
                    return typeof text === "string" ? text.replace(/\s*ms$/, "") : text;
                  },
                },
              },
            },
          } as ChartOptions<"line">,
        };
      }),
    }));
  }, [view, zoomed]);

  return (
    <section className="panel eng-section" aria-labelledby="cmp-trend-title">
      <header className="eng-section-header">
        <h2 id="cmp-trend-title" className="eng-section-title">Tren per siklus</h2>
        <span className="eng-section-meta">ms dari trigger</span>
        {/* One zoom for every chart in the rows below. */}
        <span className="cmp-trend-zoom">
          <ZoomButtons
            canZoomIn={canZoomIn}
            canZoomOut={canZoomOut}
            onZoomIn={() => zoomBy(1 / ZOOM_STEP)}
            onZoomOut={() => zoomBy(ZOOM_STEP)}
          />
        </span>
      </header>
      {!view || !rows ? (
        <p className="eng-empty">Menunggu pengukuran.</p>
      ) : (
        <div className="cmp-trend-grid">
          {view.trends.map((trend) => (
            <div key={`head-${trend.label}`} className="cmp-trend-side-head" data-side={trend.label} title={fileNameOf(trend.path)}>
              <SideBadge label={trend.label} />
            </div>
          ))}
          {rows.flatMap((row) =>
            row.cells.map((cell) => (
              <figure
                key={`${row.key}-${cell.trend.label}`}
                className="eng-trend"
                data-side={cell.trend.label}
                data-last={row.last || undefined}
              >
                <figcaption className="eng-trend-caption">
                  <strong>{row.title}</strong>
                  <ul className="eng-trend-legend">
                    {cell.phases.map((phase) => (
                      <li key={phase.prefix}>
                        <i className="eng-trend-line" style={{ background: phase.color }} />
                        {phase.prefix}
                      </li>
                    ))}
                  </ul>
                </figcaption>
                <div className="eng-trend-chart">
                  <Line data={cell.data} options={cell.options} plugins={cell.plugins} />
                </div>
              </figure>
            )),
          )}
        </div>
      )}
    </section>
  );
}

/** "A" or "B" in its colour: which recording a column, row, or bar belongs to. */
export function SideBadge({ label }: { label: SideLabel }) {
  return (
    <span className={`cmp-badge is-${label.toLowerCase()}`} aria-label={`Rekaman ${label}`}>
      {label}
    </span>
  );
}
