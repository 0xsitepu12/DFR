import { useEffect, useMemo, useRef, useState } from "react";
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
import { Line } from "react-chartjs-2";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  channelColor,
  channelPrefix,
  formatMsFromTrigger,
  formatNumber,
  formatStationTime,
  formatWaveformAxisValue,
} from "./formatters";
import type { WaveSeries } from "./types";

ChartJS.register(CategoryScale, LinearScale, BarElement, LineElement, PointElement, Tooltip, zoomPlugin);

export type TimeBounds = [number, number] | null;
export type DurationMarkers = [number, number];
export type MarkerIndex = 0 | 1;

const MARKER_COLORS = ["#0284c7", "#d97706"] as const;

// Wheel/trackpad navigation. Chromium delivers a touchpad pinch as a ctrl+wheel event whose
// deltaY maps to scale = exp(-deltaY / 100), so PINCH_ZOOM_RATE follows the fingers exactly.
// A mouse notch (deltaY ≈ 100) at SCROLL_ZOOM_RATE zooms about 1.22×.
const PINCH_ZOOM_RATE = 0.01;
const SCROLL_ZOOM_RATE = 0.002;
const MAX_ZOOM_STEP = 0.25; // cap on |log(factor)| per event, ≈ 1.28× at most
const MIN_VISIBLE_SPAN_MS = 2;

export function CombinedWaveformChart({
  waveforms,
  startEpoch,
  triggerMs,
  timeBounds,
  durationMarkers,
  onDurationMarkerChange,
  onBoundsChange,
}: {
  waveforms: WaveSeries[];
  startEpoch: number;
  /** Trigger time from the start of the recording; the time axis counts from it. */
  triggerMs: number;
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
          triggerMs={triggerMs}
          timeBounds={timeBounds}
          durationMarkers={durationMarkers}
          onDurationMarkerChange={onDurationMarkerChange}
          onBoundsChange={onBoundsChange}
          showXAxis={index === 0}
          xAxisPosition="top"
        />
      ))}
    </div>
  );
}

function WaveformPlot({
  series,
  startEpoch,
  triggerMs,
  timeBounds,
  durationMarkers,
  onDurationMarkerChange,
  onBoundsChange,
  showXAxis,
  xAxisPosition,
}: {
  series: WaveSeries;
  startEpoch: number;
  /** Trigger time from the start of the recording; the time axis counts from it. */
  triggerMs: number;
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
  const duration = series.points.length ? series.points[series.points.length - 1].x : 0;
  const markerPlugin = useMemo<Plugin<"line">>(() => ({
    id: `duration-markers-${series.name}`,
    afterDatasetsDraw: (chart) => {
      const xScale = chart.scales.x;
      if (!xScale || !chart.chartArea) return;
      const { top, bottom, left, right } = chart.chartArea;
      const { ctx } = chart;

      for (const index of [0, 1] as const) {
        const x = xScale.getPixelForValue(durationMarkersRef.current[index]);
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

  // Latest visible range, advanced synchronously by wheel events and flushed to the parent
  // once per animation frame so a fast trackpad gesture re-renders the charts at most 60×/s.
  const chartBoxRef = useRef<HTMLDivElement | null>(null);
  const onBoundsChangeRef = useRef(onBoundsChange);
  onBoundsChangeRef.current = onBoundsChange;
  const viewRef = useRef<[number, number]>(timeBounds ?? [0, duration]);
  const wheelFrameRef = useRef<number | null>(null);
  if (wheelFrameRef.current === null) {
    viewRef.current = timeBounds ?? [0, duration];
  }

  useEffect(() => {
    const element = chartBoxRef.current;
    if (!element) return;

    function handleWheel(event: WheelEvent) {
      const chart = chartRef.current;
      if (!chart || duration <= 0) return;
      const { left, right } = chart.chartArea;
      const width = right - left;
      if (width <= 0) return;
      event.preventDefault();

      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? element!.clientHeight : 1;
      const dx = event.deltaX * unit;
      const dy = event.deltaY * unit;
      const [min, max] = viewRef.current;
      const span = max - min;
      const horizontal = Math.abs(dx) > Math.abs(dy);

      let next: [number, number];
      if (horizontal || (event.shiftKey && !event.ctrlKey)) {
        // Two-finger swipe left/right (or shift + wheel) pans through time.
        const delta = horizontal ? dx : dy;
        const start = Math.max(0, Math.min(duration - span, min + (delta / width) * span));
        next = [start, start + span];
      } else {
        // Pinch (ctrl + wheel) or vertical scroll zooms around the pointer.
        const rate = event.ctrlKey ? PINCH_ZOOM_RATE : SCROLL_ZOOM_RATE;
        const step = Math.max(-MAX_ZOOM_STEP, Math.min(MAX_ZOOM_STEP, dy * rate));
        const nextSpan = Math.max(MIN_VISIBLE_SPAN_MS, Math.min(duration, span * Math.exp(step)));
        const rect = chart.canvas.getBoundingClientRect();
        const pointer = Math.max(left, Math.min(right, event.clientX - rect.left));
        const anchor = min + ((pointer - left) / width) * span;
        const start = Math.max(
          0,
          Math.min(duration - nextSpan, anchor - (anchor - min) * (nextSpan / span)),
        );
        next = [start, start + nextSpan];
      }

      viewRef.current = next;
      if (wheelFrameRef.current === null) {
        wheelFrameRef.current = requestAnimationFrame(() => {
          wheelFrameRef.current = null;
          onBoundsChangeRef.current(viewRef.current);
        });
      }
    }

    // Native listener: React's onWheel is passive and cannot stop the page from scrolling.
    element.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      element.removeEventListener("wheel", handleWheel);
      if (wheelFrameRef.current !== null) {
        cancelAnimationFrame(wheelFrameRef.current);
        wheelFrameRef.current = null;
      }
    };
  }, [duration]);

  function pointerX(event: ReactPointerEvent<HTMLDivElement>) {
    const chart = chartRef.current;
    return chart ? getRelativePosition(event.nativeEvent, chart).x : null;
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
    setDraggingMarker(nearest);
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
    onDurationMarkerChange(draggingMarker, Math.max(0, Math.min(duration, valueAtPixel)));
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
        borderColor: "#c4c9cf",
        borderWidth: 1,
        borderDash: [4, 5],
        pointRadius: 0,
        parsing: false,
      },
      {
        label: "Batas maksimum",
        data: [{ x: 0, y: series.max_value }, { x: duration, y: series.max_value }],
        borderColor: "#c4c9cf",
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
    // right: 3 matches the default x tick padding the labelled row reserves, so every row ends flush.
    layout: { padding: { top: 4, bottom: 4, right: 3 } },
    interaction: { intersect: false, mode: "nearest", axis: "x" },
    plugins: {
      legend: { display: false },
      tooltip: {
        callbacks: {
          title: (items) => {
            if (!items[0]) return "";
            const x = Number(items[0].parsed.x);
            return `${formatStationTime(startEpoch + x / 1000)} · ${formatMsFromTrigger(x - triggerMs, 1)}`;
          },
          label: (context) => `${series.name}: ${formatNumber(context.parsed.y)} ${series.unit}`,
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
        // Wheel and trackpad zoom are handled by the native wheel listener above.
        zoom: {
          mode: "x",
          wheel: { enabled: false },
          pinch: { enabled: false },
          drag: { enabled: false },
        },
      },
    },
    scales: {
      x: {
        type: "linear",
        position: xAxisPosition,
        display: true,
        // Pin the axis to the recording so the trace ends exactly at the right edge
        // instead of at the next rounded tick.
        bounds: "data",
        min: timeBounds?.[0] ?? 0,
        max: timeBounds?.[1] ?? duration,
        grid: { color: "#e8ebef" },
        ticks: {
          // Hidden tick labels must not reserve height, or middle rows lose plot space.
          display: showXAxis,
          // Keep the first/last labels inside the plot so they add no side padding;
          // otherwise the labelled row ends narrower than the rows below it.
          align: "inner",
          maxRotation: 0,
          color: "#6b7079",
          maxTicksLimit: 12,
          // Milliseconds from the trigger, as protection engineers read a fault record.
          callback: (value, _index, ticks) =>
            formatMsFromTrigger(Number(value) - triggerMs, tickDigits(ticks)),
        },
        afterBuildTicks: (scale) => {
          scale.ticks = triggerAnchoredTicks(scale.min, scale.max, triggerMs);
        },
        title: { display: false },
      },
      y: {
        grid: { color: "#e8ebef" },
        grace: "8%",
        ticks: {
          color: "#6b7079",
          maxTicksLimit: 3,
          autoSkip: false,
          includeBounds: false,
          padding: 8,
          font: { size: 11 },
          callback: (value) => formatWaveformAxisValue(Number(value)),
        },
        afterFit: (scale) => {
          scale.width = 58;
        },
      },
    },
  }), [duration, onBoundsChange, series.name, series.unit, showXAxis, startEpoch, timeBounds, triggerMs, xAxisPosition]);

  return (
    <article className="waveform-row" aria-label={`Waveform ${series.name}`}>
      <div className="waveform-label" title={series.name}>
        <strong><span className="waveform-color-dot" style={{ background: color }} />{channelPrefix(series.name)}</strong>
        <span>{series.unit}</span>
      </div>
      <div
        ref={chartBoxRef}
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

/** A round tick spacing (1, 2 or 5 × 10ⁿ) that splits `range` into about `count` intervals. */
function niceStep(range: number, count: number) {
  const raw = range / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / magnitude;
  return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * magnitude;
}

/** Time ticks on whole steps counted from the trigger, so "0 ms" always sits on the trigger. */
function triggerAnchoredTicks(min: number, max: number, triggerMs: number) {
  if (!(max > min)) return [];
  const step = niceStep(max - min, 10);
  const first = Math.ceil((min - triggerMs) / step);
  const last = Math.floor((max - triggerMs) / step);
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, offset) => ({
    value: triggerMs + (first + offset) * step,
  }));
}

/** Decimals the time labels need when zoomed below 1 ms per tick. */
function tickDigits(ticks: { value: number }[]) {
  const step = ticks.length > 1 ? Math.abs(ticks[1].value - ticks[0].value) : 1;
  return step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step) - 1e-9));
}
