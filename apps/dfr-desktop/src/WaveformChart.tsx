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
import { channelColor, formatStationTime, formatWaveformAxisValue } from "./formatters";
import type { WaveSeries } from "./types";

ChartJS.register(CategoryScale, LinearScale, BarElement, LineElement, PointElement, Tooltip, zoomPlugin);

export type TimeBounds = [number, number] | null;
export type DurationMarkers = [number, number];
export type MarkerIndex = 0 | 1;

const MARKER_COLORS = ["#1683c4", "#d17914"] as const;

export function CombinedWaveformChart({
  waveforms,
  startEpoch,
  timeBounds,
  durationMarkers,
  onDurationMarkerChange,
  onBoundsChange,
}: {
  waveforms: WaveSeries[];
  startEpoch: number;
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
          timeBounds={timeBounds}
          durationMarkers={durationMarkers}
          onDurationMarkerChange={onDurationMarkerChange}
          onBoundsChange={onBoundsChange}
          showXAxis={index === 0 || index === waveforms.length - 1}
          xAxisPosition={index === 0 ? "top" : "bottom"}
        />
      ))}
    </div>
  );
}

function WaveformPlot({
  series,
  startEpoch,
  timeBounds,
  durationMarkers,
  onDurationMarkerChange,
  onBoundsChange,
  showXAxis,
  xAxisPosition,
}: {
  series: WaveSeries;
  startEpoch: number;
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
        borderColor: "#a9b5c5",
        borderWidth: 1,
        borderDash: [4, 5],
        pointRadius: 0,
        parsing: false,
      },
      {
        label: "Batas maksimum",
        data: [{ x: 0, y: series.max_value }, { x: duration, y: series.max_value }],
        borderColor: "#a9b5c5",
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
    layout: { padding: { top: 12, bottom: 12 } },
    interaction: { intersect: false, mode: "nearest", axis: "x" },
    plugins: {
      legend: { display: false },
      tooltip: {
        callbacks: {
          title: (items) => items[0]
            ? formatStationTime(startEpoch + Number(items[0].parsed.x) / 1000)
            : "",
          label: (context) => {
            const value = context.parsed.y;
            return `${series.name}: ${value === null ? "—" : value.toFixed(2)} ${series.unit}`;
          },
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
        zoom: {
          mode: "x",
          wheel: { enabled: true },
          pinch: { enabled: true },
          drag: { enabled: false },
          onZoomComplete: ({ chart }) => {
            onBoundsChange([chart.scales.x.min, chart.scales.x.max]);
          },
        },
      },
    },
    scales: {
      x: {
        type: "linear",
        position: xAxisPosition,
        display: true,
        min: timeBounds?.[0],
        max: timeBounds?.[1],
        grid: { color: "rgba(148, 163, 184, 0.12)" },
        ticks: {
          color: showXAxis ? "#8f9db0" : "rgba(0, 0, 0, 0)",
          maxTicksLimit: 12,
          callback: (value) => formatStationTime(startEpoch + Number(value) / 1000),
        },
        title: { display: false },
      },
      y: {
        grid: { color: "rgba(148, 163, 184, 0.12)" },
        grace: "8%",
        ticks: {
          color: "#6f7f92",
          maxTicksLimit: 3,
          autoSkip: false,
          includeBounds: false,
          padding: 8,
          font: { size: 9 },
          callback: (value) => formatWaveformAxisValue(Number(value)),
        },
        afterFit: (scale) => {
          scale.width = 58;
        },
      },
    },
  }), [duration, onBoundsChange, series.name, series.unit, showXAxis, startEpoch, timeBounds, xAxisPosition]);

  return (
    <article className="waveform-row" aria-label={`Waveform ${series.name}`}>
      <div className="waveform-label" style={{ color }}>
        <span className="waveform-color-dot" />
        <strong>{series.name}</strong>
        <span>{series.unit}</span>
      </div>
      <div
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
