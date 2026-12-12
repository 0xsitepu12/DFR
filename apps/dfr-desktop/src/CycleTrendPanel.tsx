import { useMemo, useState } from "react";
import {
  Chart as ChartJS,
  LinearScale,
  LineElement,
  LogarithmicScale,
  PointElement,
  Tooltip,
  type ChartData,
  type ChartOptions,
  type Plugin,
} from "chart.js";
import { Line } from "react-chartjs-2";
import {
  GROUND_IN_MIN_DURATION_MS,
  GROUND_RISE_FACTOR,
  GROUND_RISE_FLOOR_RATIO,
  median,
  PHASE_VOLTAGE_RANGE_PU,
  type Criteria,
} from "./criteria";
import { channelColor, channelPrefix, formatMsFromTrigger, formatNumber } from "./formatters";
import { tickDigits, triggerAnchoredTicks } from "./timeAxis";
import type { DurationMarkers } from "./WaveformChart";
import type { ChecklistMetrics, FeederSummary, RecordSummary } from "./types";

ChartJS.register(LinearScale, LogarithmicScale, LineElement, PointElement, Tooltip);

const GRID = "#e8ebef";
const TICK = "#6b7079";
const ZONE = "rgba(2, 132, 199, 0.12)";
const POLE_OPEN = "rgba(107, 112, 121, 0.12)";
const MARKER_COLORS = ["#0284c7", "#d97706"] as const;
/** Currents below this are drawn on the floor of the log axis. */
export const CURRENT_FLOOR_AMPS = 1;
/** Each + or − press halves or doubles the visible time span. */
const ZOOM_STEP = 2;
/** The narrowest view, in cycles. */
export const MIN_VISIBLE_CYCLES = 8;
/** The trends end this long after the trigger: the fault and the breaker's first trip lie within it. */
export const TREND_AFTER_TRIGGER_MS = 300;

/** A shaded stretch of time (x) or of value (y), or a dashed line where from equals to. */
export interface Band {
  axis: "x" | "y";
  from: number;
  to: number;
  color: string;
  dashed?: boolean;
  /** Dash pattern of a dashed line; 4 on, 3 off when left out. */
  dash?: number[];
}

/**
 * A chart takes its plugins only when it is created, so the bands also give a key: a chart
 * keyed by it is drawn anew when they change (a threshold, a marker, another feeder).
 */
export type BandsPlugin = Plugin<"line"> & { key: string };

/** Draws the bands under the traces. */
export function bandsPlugin(bands: Band[]): BandsPlugin {
  return {
    id: "cycleTrendBands",
    key: bands
      .map((band) => [band.axis, band.from, band.to, band.color, band.dashed ? "dashed" : "", band.dash?.join(",") ?? ""].join(":"))
      .join("|"),
    beforeDatasetsDraw(chart) {
      const { ctx, chartArea, scales } = chart;
      ctx.save();
      ctx.beginPath();
      ctx.rect(chartArea.left, chartArea.top, chartArea.width, chartArea.height);
      ctx.clip();
      for (const band of bands) {
        const scale = scales[band.axis];
        const start = scale.getPixelForValue(band.from);
        const end = scale.getPixelForValue(band.to);
        if (band.dashed) {
          ctx.strokeStyle = band.color;
          ctx.lineWidth = 1.25;
          ctx.setLineDash(band.dash ?? [4, 3]);
          ctx.beginPath();
          if (band.axis === "x") {
            ctx.moveTo(start, chartArea.top);
            ctx.lineTo(start, chartArea.bottom);
          } else {
            ctx.moveTo(chartArea.left, start);
            ctx.lineTo(chartArea.right, start);
          }
          ctx.stroke();
          ctx.setLineDash([]);
          continue;
        }
        ctx.fillStyle = band.color;
        if (band.axis === "x") {
          ctx.fillRect(Math.min(start, end), chartArea.top, Math.abs(end - start), chartArea.height);
        } else {
          ctx.fillRect(chartArea.left, Math.min(start, end), chartArea.width, Math.abs(end - start));
        }
      }
      ctx.restore();
    },
  };
}

export function baseOptions(unitLabel: (value: number) => string, min: number, max: number): ChartOptions<"line"> {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    parsing: false,
    normalized: true,
    interaction: { mode: "nearest", axis: "x", intersect: false },
    elements: { point: { radius: 0, hitRadius: 6 }, line: { borderWidth: 1.5 } },
    plugins: {
      legend: { display: false },
      tooltip: {
        callbacks: {
          title: (items) => (items[0] ? formatMsFromTrigger(Number(items[0].parsed.x)) : ""),
          label: (context) => `${context.dataset.label}: ${unitLabel(Number(context.parsed.y))}`,
        },
      },
    },
    scales: {
      x: {
        type: "linear",
        min,
        max,
        grid: { color: GRID },
        ticks: {
          color: TICK,
          font: { size: 11 },
          maxRotation: 0,
          callback: (value, _index, ticks) => formatMsFromTrigger(Number(value), tickDigits(ticks)),
        },
        afterBuildTicks: (scale) => {
          scale.ticks = triggerAnchoredTicks(scale.min, scale.max, 0);
        },
      },
    },
  };
}

interface Series {
  label: string;
  color: string;
  values: (number | null)[];
  bold?: boolean;
  lineStyle?: "dashed" | "dotted";
}

export function CycleTrendPanel({
  record,
  feeder,
  metrics,
  criteria,
  durationMarkers,
}: {
  record: RecordSummary;
  feeder: FeederSummary | null;
  metrics: ChecklistMetrics | null;
  criteria: Criteria;
  durationMarkers: DurationMarkers;
}) {
  const samplesPerCycle = Math.round(record.sampleRateHz / record.lineFrequencyHz);
  const cycleMs = (samplesPerCycle / record.sampleRateHz) * 1000;
  const triggerMs = (record.triggerSampleIndex / record.sampleRateHz) * 1000;
  const preTriggerCycles = Math.floor(record.triggerSampleIndex / Math.max(1, samplesPerCycle));
  const rise = criteria.groundDuration.duration;
  // Which rule set the threshold: three times the pre-trigger IN, or the floor of a share of In.
  const thresholdBasis = rise && rise.thresholdAmps > GROUND_RISE_FACTOR * rise.baselineAmps + 1e-9
    ? `min. ${formatNumber(GROUND_RISE_FLOOR_RATIO * 100, 0)}% In`
    : `${GROUND_RISE_FACTOR}× pra-trigger`;

  const view = useMemo(() => {
    if (!metrics || !feeder) return null;
    const cycleCount = metrics.groundFundamentalRmsByCycleFullRecord.length;
    if (cycleCount === 0) return null;
    // Each cycle is plotted at its centre, in ms from the trigger.
    const xOf = (cycle: number) => (cycle + 0.5) * cycleMs - triggerMs;
    // From the start of the recording to TREND_AFTER_TRIGGER_MS after the trigger. Only the
    // cycles that reach into it are plotted, so the axes and peaks fit what is shown.
    const endMs = Math.min(cycleCount * cycleMs, triggerMs + TREND_AFTER_TRIGGER_MS);
    const shownCycles = Math.min(cycleCount, Math.ceil(endMs / cycleMs));
    const shown = (values: (number | null)[]) => values.slice(0, shownCycles);
    const range: [number, number] = [-triggerMs, endMs - triggerMs];

    const currents: Series[] = metrics.currentFundamentalRmsByCycleFullRecord.map((values, index) => ({
      label: channelPrefix([feeder.ir, feeder.is, feeder.it][index]),
      color: channelColor([feeder.ir, feeder.is, feeder.it][index]),
      values: shown(values),
    }));
    const ground: Series[] = [{
      label: channelPrefix(feeder.ground),
      color: channelColor(feeder.ground),
      values: shown(metrics.groundFundamentalRmsByCycleFullRecord),
      bold: true,
    }];
    const voltages: Series[] = metrics.voltageFundamentalRmsByCycleFullRecord.map((values, index) => {
      const name = [feeder.vr, feeder.vs, feeder.vt][index];
      const reference = median(values.slice(0, preTriggerCycles));
      return {
        label: channelPrefix(name),
        color: channelColor(name),
        values: shown(values).map((value) =>
          value === null || reference === null || reference <= Number.EPSILON ? null : value / reference,
        ),
      };
    });
    const toData = (series: Series[], floor?: number): ChartData<"line", { x: number; y: number | null }[]> => ({
      datasets: series.map((item) => ({
        label: item.label,
        borderColor: item.color,
        backgroundColor: item.color,
        borderWidth: item.bold ? 2.25 : 1.25,
        borderDash: item.lineStyle === "dashed" ? [5, 3] : item.lineStyle === "dotted" ? [1, 3] : undefined,
        data: item.values.map((value, cycle) => ({
          x: xOf(cycle),
          y: value === null ? null : floor === undefined ? value : Math.max(floor, value),
        })),
      })),
    });

    // Consecutive pole-open cycles become one grey stretch.
    const poleOpenBands: Band[] = [];
    rise?.poleOpenByCycle.forEach((open, cycle) => {
      if (!open) return;
      const last = poleOpenBands[poleOpenBands.length - 1];
      const from = cycle * cycleMs - triggerMs;
      if (last && Math.abs(last.to - from) < 1e-6) last.to = from + cycleMs;
      else poleOpenBands.push({ axis: "x", from, to: from + cycleMs, color: POLE_OPEN });
    });
    const markerLines: Band[] = durationMarkers.map((ms, index) => ({
      axis: "x" as const,
      from: ms - triggerMs,
      to: ms - triggerMs,
      color: MARKER_COLORS[index],
      dashed: true,
    }));
    const riseBand: Band[] = rise?.run
      ? [{
        axis: "x",
        from: rise.run.startCycle * cycleMs - triggerMs,
        to: (rise.run.startCycle + rise.run.cycleCount) * cycleMs - triggerMs,
        color: ZONE,
      }]
      : [];
    const thresholdLine: Band[] = rise
      ? [{ axis: "y", from: rise.thresholdAmps, to: rise.thresholdAmps, color: channelColor(feeder.ground), dashed: true }]
      : [];
    const baselineLine: Band[] = rise && rise.baselineAmps > 0
      ? [{ axis: "y", from: rise.baselineAmps, to: rise.baselineAmps, color: TICK, dashed: true }]
      : [];

    const currentMax = Math.max(
      CURRENT_FLOOR_AMPS * 10,
      ...currents.flatMap((item) => item.values.filter((value): value is number => value !== null)),
    );
    const autoCurrentMax = 10 ** (Math.ceil(Math.log10(currentMax)) + 1);
    const currentOptions = baseOptions((value) => `${formatNumber(value, 1)} A`, ...range);
    currentOptions.scales = {
      ...currentOptions.scales,
      y: {
        type: "logarithmic",
        min: CURRENT_FLOOR_AMPS,
        max: autoCurrentMax,
        grid: { color: GRID },
        ticks: {
          color: TICK,
          font: { size: 11 },
          // Show only decade labels; one extra decade keeps large peaks off the top edge.
          callback: (value) => {
            const numericValue = Number(value);
            const exponent = Math.log10(numericValue);
            if (Math.abs(exponent - Math.round(exponent)) > 1e-9) return "";
            return numericValue >= 1000
              ? `${formatNumber(numericValue / 1000, 0)}k`
              : formatNumber(numericValue, 0);
          },
        },
        afterFit: (scale) => {
          scale.width = 44;
        },
      },
    };

    const groundPeak = Math.max(0, ...ground[0].values.filter((value): value is number => value !== null));
    const groundOptions = baseOptions((value) => `${formatNumber(value, 1)} A`, ...range);
    groundOptions.scales = {
      ...groundOptions.scales,
      y: {
        type: "linear",
        min: 0,
        // Room above the peak, and the threshold always in view.
        suggestedMax: Math.max(groundPeak * 1.1, (rise?.thresholdAmps ?? 0) * 1.5, 1),
        grid: { color: GRID },
        ticks: { color: TICK, font: { size: 11 }, maxTicksLimit: 7, callback: (value) => formatNumber(Number(value), 0) },
        afterFit: (scale) => {
          scale.width = 44;
        },
      },
    };

    const voltageValues = voltages.flatMap((item) => item.values.filter((value): value is number => value !== null));
    const voltageOptions = baseOptions((value) => `${formatNumber(value, 2)} pu`, ...range);
    voltageOptions.scales = {
      ...voltageOptions.scales,
      y: {
        type: "linear",
        min: 0,
        max: Math.max(1.2, Math.ceil(Math.max(0, ...voltageValues) * 10) / 10),
        grid: { color: GRID },
        ticks: { color: TICK, font: { size: 11 }, stepSize: 0.2, callback: (value) => formatNumber(Number(value), 1) },
        afterFit: (scale) => {
          scale.width = 44;
        },
      },
    };
    return {
      range,
      currents,
      ground,
      voltages,
      groundPeak,
      currentData: toData(currents, CURRENT_FLOOR_AMPS),
      groundData: toData(ground),
      voltageData: toData(voltages),
      currentOptions,
      groundOptions,
      voltageOptions,
      currentBands: bandsPlugin([...poleOpenBands, ...markerLines]),
      groundBands: bandsPlugin([...poleOpenBands, ...riseBand, ...baselineLine, ...thresholdLine, ...markerLines]),
      voltageBands: bandsPlugin([
        { axis: "y", from: PHASE_VOLTAGE_RANGE_PU[0], to: PHASE_VOLTAGE_RANGE_PU[1], color: ZONE },
        ...poleOpenBands,
        ...markerLines,
      ]),
      hasPoleOpen: poleOpenBands.length > 0,
    };
  }, [cycleMs, durationMarkers, feeder, metrics, preTriggerCycles, rise, triggerMs]);

  // One time window for all three charts, so a zoom keeps them lined up. It belongs to the
  // record it was set on, and opening another record shows the whole of it again.
  const [zoom, setZoom] = useState<{ record: RecordSummary; range: [number, number] } | null>(null);
  const visible = view && zoom?.record === record ? zoom.range : view?.range ?? null;
  const fullSpan = view ? view.range[1] - view.range[0] : 0;
  const minSpan = Math.min(fullSpan, MIN_VISIBLE_CYCLES * cycleMs);
  const canZoomIn = visible !== null && visible[1] - visible[0] > minSpan + 1e-6;
  const canZoomOut = visible !== null && visible[1] - visible[0] < fullSpan - 1e-6;

  function zoomBy(factor: number) {
    if (!view || !visible) return;
    const [fullMin, fullMax] = view.range;
    const [min, max] = visible;
    // Centre on the middle of the markers while they are in view, so the event stays in sight.
    const markerMiddle = (durationMarkers[0] + durationMarkers[1]) / 2 - triggerMs;
    const centre = markerMiddle > min && markerMiddle < max ? markerMiddle : (min + max) / 2;
    const span = Math.min(fullSpan, Math.max(minSpan, (max - min) * factor));
    if (span >= fullSpan - 1e-6) {
      setZoom(null);
      return;
    }
    const start = centre - span / 2;
    const clamped = Math.min(Math.max(start, fullMin), fullMax - span);
    setZoom({ record, range: [clamped, clamped + span] });
  }

  const windowed = useMemo(() => {
    if (!view || !visible) return null;
    const withRange = (options: ChartOptions<"line">): ChartOptions<"line"> => ({
      ...options,
      scales: { ...options.scales, x: { ...options.scales?.x, min: visible[0], max: visible[1] } },
    });
    return {
      current: withRange(view.currentOptions),
      ground: withRange(view.groundOptions),
      voltage: withRange(view.voltageOptions),
    };
  }, [view, visible]);

  const zoomButtons = (
    <ZoomButtons
      canZoomIn={canZoomIn}
      canZoomOut={canZoomOut}
      onZoomIn={() => zoomBy(1 / ZOOM_STEP)}
      onZoomOut={() => zoomBy(ZOOM_STEP)}
    />
  );

  return (
    <section className="panel eng-section" aria-labelledby="eng-trend-title">
      <header className="eng-section-header">
        <h2 id="eng-trend-title" className="eng-section-title">Tren per siklus</h2>
        <span className="eng-section-meta">
          Awal rekaman s/d +{TREND_AFTER_TRIGGER_MS} ms · RMS fundamental tiap siklus · waktu dalam ms dari trigger
        </span>
      </header>
      {!view || !windowed ? (
        <p className="eng-empty">Menunggu pengukuran.</p>
      ) : (
        <div className="eng-trend-grid">
          <figure className="eng-trend">
            <figcaption className="eng-trend-caption">
              <strong>Arus fasa (A, skala log)</strong>
              <span>Kutub terbuka: arus fasa &lt; 10% arus sebelum trigger</span>
            </figcaption>
            <div className="eng-trend-chart">
              <Line key={view.currentBands.key} data={view.currentData} options={windowed.current} plugins={[view.currentBands]} />
              {zoomButtons}
            </div>
            <TrendLegend
              series={view.currents}
              extras={[
                ...(view.hasPoleOpen ? [{ label: "Kutub terbuka", swatch: "pole" as const }] : []),
                { label: "Penanda", swatch: "marker" },
              ]}
            />
          </figure>
          <figure className="eng-trend">
            <figcaption className="eng-trend-caption">
              <strong>Arus netral IN (A)</strong>
              <span>
                Naik {rise?.hasData ? `${formatNumber(rise.durationMs, 0)} ms` : "—"} (syarat ≥ {GROUND_IN_MIN_DURATION_MS} ms)
                {" · "}puncak {formatNumber(view.groundPeak, 1)} A
              </span>
            </figcaption>
            <div className="eng-trend-chart">
              <Line key={view.groundBands.key} data={view.groundData} options={windowed.ground} plugins={[view.groundBands]} />
              {zoomButtons}
            </div>
            <TrendLegend
              series={view.ground}
              extras={[
                { label: `Ambang ${formatNumber(rise?.thresholdAmps, 1)} A (${thresholdBasis})`, swatch: "threshold" },
                { label: `Pra-trigger ${formatNumber(rise?.baselineAmps, 1)} A`, swatch: "baseline" },
                { label: "Periode naik yang dihitung", swatch: "zone" },
                ...(view.hasPoleOpen ? [{ label: "Kutub terbuka (tidak dihitung)", swatch: "pole" as const }] : []),
                { label: "Penanda", swatch: "marker" },
              ]}
            />
          </figure>
          <figure className="eng-trend">
            <figcaption className="eng-trend-caption">
              <strong>Tegangan fasa (pu)</strong>
              <span>Terhadap tegangan sebelum trigger · pita {formatNumber(PHASE_VOLTAGE_RANGE_PU[0], 1)}–{formatNumber(PHASE_VOLTAGE_RANGE_PU[1], 1)} pu</span>
            </figcaption>
            <div className="eng-trend-chart">
              <Line key={view.voltageBands.key} data={view.voltageData} options={windowed.voltage} plugins={[view.voltageBands]} />
              {zoomButtons}
            </div>
            <TrendLegend
              series={view.voltages}
              extras={[
                { label: "Pita 0,6–0,9 pu (syarat Pohon)", swatch: "zone" },
                ...(view.hasPoleOpen ? [{ label: "Kutub terbuka", swatch: "pole" as const }] : []),
                { label: "Penanda", swatch: "marker" },
              ]}
            />
          </figure>
        </div>
      )}
    </section>
  );
}

export function LineToLineVoltageChart({
  record,
  feeder,
  metrics,
  durationMarkers,
}: {
  record: RecordSummary;
  feeder: FeederSummary | null;
  metrics: ChecklistMetrics | null;
  durationMarkers: DurationMarkers;
}) {
  const samplesPerCycle = Math.round(record.sampleRateHz / record.lineFrequencyHz);
  const cycleMs = (samplesPerCycle / record.sampleRateHz) * 1000;
  const triggerMs = (record.triggerSampleIndex / record.sampleRateHz) * 1000;
  const view = useMemo(() => {
    if (!metrics || !feeder) return null;
    const valuesByCycle = metrics.lineToLineVoltageFundamentalRmsByCycleFullRecord;
    const cycleCount = valuesByCycle[0]?.length ?? 0;
    if (cycleCount === 0) return null;
    const preTriggerCycles = Math.floor(record.triggerSampleIndex / Math.max(1, samplesPerCycle));
    const baselineValues = valuesByCycle
      .flatMap((values) => values.slice(0, preTriggerCycles))
      .filter((value): value is number => value !== null && Number.isFinite(value));
    const baselineRms = median(baselineValues);
    const baselineKv = baselineRms === null ? null : baselineRms / 1000;

    const endMs = Math.min(cycleCount * cycleMs, triggerMs + TREND_AFTER_TRIGGER_MS);
    const shownCycles = Math.min(cycleCount, Math.ceil(endMs / cycleMs));
    const range: [number, number] = [-triggerMs, endMs - triggerMs];
    const series: Series[] = valuesByCycle.map((values, index) => ({
      label: ["VRS", "VST", "VTR"][index],
      color: channelColor([feeder.vr, feeder.vs, feeder.vt][index]),
      values: values.slice(0, shownCycles).map((value) => value === null ? null : value / 1000),
      lineStyle: index === 1 ? "dashed" : index === 2 ? "dotted" : undefined,
    }));
    const lineToLineValues = series.flatMap((item) =>
      item.values.filter((value): value is number => value !== null),
    );
    const chartMax = Math.max(0, baselineKv ?? 0, ...lineToLineValues);
    const data: ChartData<"line", { x: number; y: number | null }[]> = {
      datasets: series.map((item) => ({
        label: item.label,
        borderColor: item.color,
        backgroundColor: item.color,
        borderWidth: 1.5,
        borderDash: item.lineStyle === "dashed" ? [5, 3] : item.lineStyle === "dotted" ? [1, 3] : undefined,
        data: item.values.map((value, cycle) => ({
          x: (cycle + 0.5) * cycleMs - triggerMs,
          y: value,
        })),
      })),
    };
    const options = baseOptions((value) => `${formatNumber(value, 0)} kV`, ...range);
    options.scales = {
      ...options.scales,
      y: {
        type: "linear",
        min: 0,
        max: Math.max(10, Math.ceil(chartMax * 1.1 / 10) * 10),
        grid: { color: GRID },
        ticks: {
          color: TICK,
          font: { size: 11 },
          maxTicksLimit: 7,
          callback: (value) => formatNumber(Number(value), 0),
        },
        afterFit: (scale) => {
          scale.width = 44;
        },
      },
    };
    const markerLines: Band[] = durationMarkers.map((ms, index) => ({
      axis: "x",
      from: ms - triggerMs,
      to: ms - triggerMs,
      color: MARKER_COLORS[index],
      dashed: true,
    }));
    return {
      data,
      options,
      range,
      series,
      baselineKv,
      bands: bandsPlugin([
        ...(baselineKv === null
          ? []
          : [{ axis: "y" as const, from: baselineKv, to: baselineKv, color: TICK, dashed: true }]),
        ...markerLines,
      ]),
    };
  }, [cycleMs, durationMarkers, feeder, metrics, triggerMs]);

  const [zoom, setZoom] = useState<{ record: RecordSummary; range: [number, number] } | null>(null);
  const visible = view && zoom?.record === record ? zoom.range : view?.range ?? null;
  const fullSpan = view ? view.range[1] - view.range[0] : 0;
  const minSpan = Math.min(fullSpan, MIN_VISIBLE_CYCLES * cycleMs);
  const canZoomIn = visible !== null && visible[1] - visible[0] > minSpan + 1e-6;
  const canZoomOut = visible !== null && visible[1] - visible[0] < fullSpan - 1e-6;

  function zoomBy(factor: number) {
    if (!view || !visible) return;
    const [fullMin, fullMax] = view.range;
    const [min, max] = visible;
    const markerMiddle = (durationMarkers[0] + durationMarkers[1]) / 2 - triggerMs;
    const centre = markerMiddle > min && markerMiddle < max ? markerMiddle : (min + max) / 2;
    const span = Math.min(fullSpan, Math.max(minSpan, (max - min) * factor));
    if (span >= fullSpan - 1e-6) {
      setZoom(null);
      return;
    }
    const start = centre - span / 2;
    const clamped = Math.min(Math.max(start, fullMin), fullMax - span);
    setZoom({ record, range: [clamped, clamped + span] });
  }

  const options = useMemo<ChartOptions<"line"> | null>(() => {
    if (!view || !visible) return null;
    return {
      ...view.options,
      scales: { ...view.options.scales, x: { ...view.options.scales?.x, min: visible[0], max: visible[1] } },
    };
  }, [view, visible]);

  return (
    <section className="panel eng-section eng-line-voltage" aria-labelledby="eng-line-voltage-title">
      <header className="eng-section-header">
        <h2 id="eng-line-voltage-title" className="eng-section-title">Tegangan antar-fasa</h2>
        <span className="eng-section-meta">RMS fundamental · acuan pra-gangguan</span>
      </header>
      {!view || !options ? (
        <p className="eng-empty">Menunggu pengukuran tegangan.</p>
      ) : (
        <figure className="eng-line-voltage-figure">
          <div className="eng-trend-chart">
            <Line key={view.bands.key} data={view.data} options={options} plugins={[view.bands]} />
            <ZoomButtons
              canZoomIn={canZoomIn}
              canZoomOut={canZoomOut}
              onZoomIn={() => zoomBy(1 / ZOOM_STEP)}
              onZoomOut={() => zoomBy(ZOOM_STEP)}
            />
          </div>
          <TrendLegend
            series={view.series}
            extras={[
              ...(view.baselineKv === null
                ? []
                : [{ label: `Pra-gangguan ${formatNumber(view.baselineKv, 0)} kV`, swatch: "baseline" as const }]),
              { label: "Penanda", swatch: "marker" },
            ]}
          />
        </figure>
      )}
    </section>
  );
}

function TrendLegend({
  series,
  extras,
}: {
  series: Series[];
  extras: { label: string; swatch: "zone" | "threshold" | "baseline" | "pole" | "marker" | "nominal" }[];
}) {
  return (
    <ul className="eng-trend-legend">
      {series.map((item) => (
        <li key={item.label}>
          <i
            className={`eng-trend-line${item.bold ? " bold" : ""}${item.lineStyle ? ` ${item.lineStyle}` : ""}`}
            style={item.lineStyle ? { borderTopColor: item.color } : { background: item.color }}
          />
          {item.label}
        </li>
      ))}
      {extras.map((item) => (
        <li key={item.label}>
          <i className={`eng-trend-swatch ${item.swatch}`} />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

/** The + and − in the corner of each chart: halve or double the visible time span. */
export function ZoomButtons({
  canZoomIn,
  canZoomOut,
  onZoomIn,
  onZoomOut,
}: {
  canZoomIn: boolean;
  canZoomOut: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
}) {
  return (
    <div className="eng-trend-zoom" role="group" aria-label="Zoom waktu">
      <button type="button" onClick={onZoomIn} disabled={!canZoomIn} aria-label="Zoom in" title="Zoom in">+</button>
      <button type="button" onClick={onZoomOut} disabled={!canZoomOut} aria-label="Zoom out" title="Zoom out">−</button>
    </div>
  );
}
