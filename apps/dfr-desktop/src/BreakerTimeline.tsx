import { useEffect, useMemo, useRef, useState } from "react";
import {
  Chart as ChartJS,
  BarElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  type ChartData,
  type ChartOptions,
  type Plugin,
} from "chart.js";
import { Bar } from "react-chartjs-2";
import { formatMsFromTrigger, formatNumber } from "./formatters";
import { triggerAnchoredTicks } from "./timeAxis";
import { MARKER_COLORS, type DurationMarkers, type TimeBounds } from "./WaveformChart";
import type { DigitalSignal, DigitalSignalKind, RecordSummary } from "./types";

ChartJS.register(BarElement, CategoryScale, LinearScale, Tooltip);

/** Height of one signal line inside the PMT row of the waveform stack. */
const LINE_SPACING_PX = 13;
/** The waveform rows' y axis width, so the PMT lines start at the same x as the traces. */
const AXIS_WIDTH_PX = 58;
/** Row padding (2 + 2) plus chart padding (2 + 2). */
const ROW_CHROME_PX = 8;
/** A breaker closed or a signal at rest: a faint hairline. Open or active: a firm line. */
const REST_LINE_PX = 1;
const ACTIVE_LINE_PX = 3;
/** Shortest drawn active stretch, so a pulse of one sample stays visible. */
const MIN_ACTIVE_PX = 2;

const REST_COLOR = "#b4bac2";
const KIND_COLORS: Record<DigitalSignalKind, string> = {
  breaker: "#c4242a",
  trip: "#92400e",
  reclose: "#0f766e",
  protection: "#555b63",
  teleprotection: "#555b63",
  other: "#555b63",
};
const KIND_LABELS: Record<DigitalSignalKind, string> = {
  breaker: "PMT",
  trip: "Trip",
  reclose: "A/R",
  protection: "Proteksi",
  teleprotection: "Teleproteksi",
  other: "Lainnya",
};
const KIND_ORDER: DigitalSignalKind[] = ["breaker", "trip", "reclose", "protection", "teleprotection", "other"];
/** Shown without asking: what explains a breaker opening and closing again. */
const MAIN_KINDS = new Set<DigitalSignalKind>(["breaker", "trip", "reclose"]);
const PHASE_RANK = { R: 0, S: 1, T: 2 } as const;
const LEGEND = "Garis tipis: PMT masuk / sinyal tidak aktif. Garis tebal: PMT lepas (merah), trip (coklat), A/R (hijau).";

type SegmentState = "closed" | "open" | "active";
const STATE_LABELS: Record<SegmentState, string> = { closed: "Masuk", open: "Lepas", active: "Aktif" };

/** One hover area: a stretch of constant state on one line, in ms from the start of the recording. */
interface Segment {
  x: [number, number];
  y: string;
  state: SegmentState;
  name: string;
}

interface TimelineRow {
  label: string;
  /** Long name for the sequence of events and the notes. */
  title: string;
  signal: DigitalSignal;
}

/** One stretch of a line as drawn: hairline at rest, firm line when open or active. */
interface TraceLine {
  rowIndex: number;
  startMs: number;
  endMs: number;
  active: boolean;
  color: string;
}

/**
 * Breaker status of the selected bay as the last row of the waveform stack: one line per pole,
 * trip and reclose, on the waveforms' time axis.
 */
export function BreakerRow({
  signals,
  error,
  bay,
  record,
  timeBounds,
  durationMarkers,
}: {
  signals: DigitalSignal[] | null;
  error: string;
  bay: string;
  record: RecordSummary;
  timeBounds: TimeBounds;
  durationMarkers: DurationMarkers;
}) {
  const [showAll, setShowAll] = useState(false);
  const msPerSample = 1000 / record.sampleRateHz;
  const durationMs = Math.max(0, record.sampleCount - 1) * msPerSample;
  const triggerMs = record.triggerSampleIndex * msPerSample;

  const bayOwn = useMemo(() => (signals ?? []).filter((signal) => signal.bay === bay), [bay, signals]);
  const rows = useMemo(() => timelineRows(bayOwn, showAll), [bayOwn, showAll]);
  const hiddenCount = bayOwn.filter((signal) => !MAIN_KINDS.has(signal.kind) && hasActivity(signal)).length;
  const summary = useMemo(() => {
    const sequence = sequenceOf(rows, msPerSample).map(
      (event) => `${event.text} ${formatMsFromTrigger(event.atMs - triggerMs, 1)}`,
    );
    return [`Status PMT ${bay}`, ...sequence, LEGEND].join("\n");
  }, [bay, msPerSample, rows, triggerMs]);
  const lines = useMemo(() => traceLines(rows, msPerSample, durationMs), [durationMs, msPerSample, rows]);

  const chartRef = useRef<ChartJS<"bar", Segment[], string> | null>(null);
  const drawRef = useRef({ rows, lines, durationMarkers, msPerSample, triggerMs });
  drawRef.current = { rows, lines, durationMarkers, msPerSample, triggerMs };
  useEffect(() => {
    chartRef.current?.draw();
  }, [durationMarkers]);

  const data = useMemo<ChartData<"bar", Segment[], string>>(() => {
    const closed: Segment[] = [];
    const open: Segment[] = [];
    const active = new Map<DigitalSignalKind, Segment[]>();
    for (const { label, signal } of rows) {
      for (const stretch of stretchesOf(signal, msPerSample, durationMs)) {
        const segment = (state: SegmentState): Segment => ({
          x: [stretch.startMs, stretch.endMs],
          y: label,
          state,
          name: signal.name,
        });
        if (signal.kind === "breaker") {
          if (isOpen(signal, stretch.high)) open.push(segment("open"));
          else closed.push(segment("closed"));
        } else if (stretch.high) {
          active.set(signal.kind, [...(active.get(signal.kind) ?? []), segment("active")]);
        }
      }
    }
    // The bars are invisible: they only give the tooltip something to hover. The lines are
    // drawn by the plugin below, snapped to whole device pixels so they stay sharp.
    const dataset = (label: string, segments: Segment[]) => ({
      label,
      data: segments,
      backgroundColor: "transparent",
      hoverBackgroundColor: "transparent",
      borderWidth: 0,
      borderSkipped: false as const,
      grouped: false,
      barPercentage: 1,
      categoryPercentage: 1,
      minBarLength: 4,
    });
    return {
      labels: rows.map((row) => row.label),
      datasets: [
        dataset("Masuk", closed),
        dataset("Lepas", open),
        ...KIND_ORDER.filter((kind) => active.has(kind)).map((kind) =>
          dataset(KIND_LABELS[kind], active.get(kind) ?? []),
        ),
      ],
    };
  }, [durationMs, msPerSample, rows]);

  const plugin = useMemo<Plugin<"bar">>(() => ({
    id: "breaker-lines",
    beforeDatasetsDraw: (chart) => {
      const { ctx, chartArea, scales } = chart;
      const xScale = scales.x;
      const yScale = scales.y;
      if (!xScale || !yScale || !chartArea) return;
      const { left, right } = chartArea;
      const ratio = chart.currentDevicePixelRatio || 1;
      const snap = (value: number) => Math.round(value * ratio) / ratio;

      ctx.save();
      // Hairlines first, so a firm line always lies on top where both meet.
      for (const active of [false, true]) {
        const thickness = Math.max(1, Math.round((active ? ACTIVE_LINE_PX : REST_LINE_PX) * ratio)) / ratio;
        for (const line of drawRef.current.lines) {
          if (line.active !== active) continue;
          let start = snap(Math.max(left, xScale.getPixelForValue(line.startMs)));
          let end = snap(Math.min(right, xScale.getPixelForValue(line.endMs)));
          if (end < left || start > right) continue;
          if (active && end - start < MIN_ACTIVE_PX) {
            end = Math.min(right, start + MIN_ACTIVE_PX);
            start = end - MIN_ACTIVE_PX;
          }
          if (end <= start) continue;
          const top = snap(yScale.getPixelForValue(line.rowIndex) - thickness / 2);
          ctx.fillStyle = line.color;
          ctx.fillRect(start, top, end - start, thickness);
        }
      }
      ctx.restore();
    },
    // Marker lines as on the waveform rows, and the time of each change written beside it.
    afterDatasetsDraw: (chart) => {
      const { ctx, chartArea, scales } = chart;
      const xScale = scales.x;
      const yScale = scales.y;
      if (!xScale || !yScale || !chartArea) return;
      const { left, right, top, bottom } = chartArea;
      const current = drawRef.current;

      ctx.save();
      for (const index of [0, 1] as const) {
        const x = xScale.getPixelForValue(current.durationMarkers[index]);
        if (x < left || x > right) continue;
        ctx.strokeStyle = MARKER_COLORS[index];
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, bottom);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      ctx.font = "10px 'Segoe UI', Arial, sans-serif";
      ctx.textBaseline = "middle";
      current.rows.forEach((row, rowIndex) => {
        const y = yScale.getPixelForValue(rowIndex);
        let lastRight = -Infinity;
        for (const { atMs, intoNormal } of labelledChanges(row.signal, current.msPerSample)) {
          const x = xScale.getPixelForValue(atMs);
          if (x < left || x > right) continue;
          const text = formatMsFromTrigger(atMs - current.triggerMs, 1);
          const width = ctx.measureText(text).width;
          // Write on the side where the line is at rest, so the label never hides a firm line.
          let textLeft = intoNormal ? x + 4 : x - 4 - width;
          if (textLeft < left) textLeft = x + 4;
          if (textLeft + width > right) textLeft = x - 4 - width;
          if (textLeft < lastRight + 4) continue;
          ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
          ctx.fillRect(textLeft - 2, y - 5.5, width + 4, 11);
          ctx.fillStyle = "#111418";
          ctx.fillText(text, textLeft, y);
          lastRight = textLeft + width;
        }
      });
      ctx.restore();
    },
  }), []);

  const options = useMemo<ChartOptions<"bar">>(() => ({
    indexAxis: "y",
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    // right: 3 matches the waveform rows, so every row ends flush.
    layout: { padding: { top: 2, bottom: 2, right: 3 } },
    interaction: { mode: "nearest", intersect: true },
    plugins: {
      legend: { display: false },
      tooltip: {
        displayColors: false,
        callbacks: {
          title: (items) => (items[0]?.raw as Segment | undefined)?.name ?? "",
          label: (context) => {
            const segment = context.raw as Segment;
            const [start, end] = segment.x;
            return `${STATE_LABELS[segment.state]} ${formatMsFromTrigger(start - triggerMs, 1)} s/d ${formatMsFromTrigger(end - triggerMs, 1)} · ${formatNumber(end - start, 1)} ms`;
          },
        },
      },
    },
    scales: {
      x: {
        type: "linear",
        bounds: "data",
        min: timeBounds?.[0] ?? 0,
        max: timeBounds?.[1] ?? durationMs,
        // The top waveform row carries the time labels; the grid follows the same ticks. No
        // tick marks either, or the axis takes height from the lines.
        grid: { color: "#e8ebef", drawTicks: false },
        border: { display: false },
        ticks: { display: false, padding: 0 },
        afterBuildTicks: (scale) => {
          scale.ticks = triggerAnchoredTicks(scale.min, scale.max, triggerMs);
        },
      },
      y: {
        type: "category",
        // Each signal is its own line; separators between them would read as more hairlines.
        grid: { display: false },
        border: { display: false },
        ticks: { color: "#3d4248", font: { size: 10 }, padding: 6, autoSkip: false },
        afterFit: (scale) => {
          scale.width = AXIS_WIDTH_PX;
          // Each label sits on its own line, so the axis needs no room above or below.
          scale.paddingTop = 0;
          scale.paddingBottom = 0;
        },
      },
    },
  }), [durationMs, timeBounds, triggerMs]);

  const message = error
    ? error
    : signals === null
      ? "Membaca kanal digital…"
      : rows.length === 0
        ? `Tidak ada kanal status PMT atau trip untuk bay ${bay}.`
        : "";
  const height = message ? 26 : rows.length * LINE_SPACING_PX + ROW_CHROME_PX;

  return (
    <article
      className="waveform-row breaker-row"
      style={{ height }}
      aria-label={`Status PMT ${bay}`}
    >
      <div className="waveform-label breaker-label" title={message || summary}>
        <strong>PMT</strong>
        {hiddenCount > 0 && !message && (
          <button
            type="button"
            className="breaker-more"
            aria-pressed={showAll}
            onClick={() => setShowAll((value) => !value)}
            title={showAll
              ? "Sembunyikan proteksi, teleproteksi, dan sinyal lain"
              : `Tampilkan ${hiddenCount} sinyal lain bay ini yang berubah selama rekaman`}
          >
            {showAll ? "−" : `+${hiddenCount}`}
          </button>
        )}
      </div>
      {message ? (
        <p className="breaker-message" role="status">{message}</p>
      ) : (
        <div className="waveform-chart">
          <Bar ref={chartRef} data={data} options={options} plugins={[plugin]} />
        </div>
      )}
    </article>
  );
}

/**
 * What the breaker lines say that needs attention, for the page's title row: a pole that
 * stays open after reclose, and other bays whose breaker moved (the fault may be there).
 */
export function BreakerNotes({
  signals,
  bay,
  record,
  onBayChange,
}: {
  signals: DigitalSignal[] | null;
  bay: string;
  record: RecordSummary;
  onBayChange: (bay: string) => void;
}) {
  const msPerSample = 1000 / record.sampleRateHz;
  const triggerMs = record.triggerSampleIndex * msPerSample;
  const notes = useMemo(() => {
    const rows = timelineRows((signals ?? []).filter((signal) => signal.bay === bay), false);
    return breakerNotes(rows, msPerSample, triggerMs);
  }, [bay, msPerSample, signals, triggerMs]);
  const otherBays = useMemo(
    () => movedBays(signals ?? [], bay, msPerSample, triggerMs),
    [bay, msPerSample, signals, triggerMs],
  );
  if (notes.length === 0 && otherBays.length === 0) return null;

  return (
    <p className="breaker-notes">
      {notes.map((note) => <span key={note}>{note}</span>)}
      {otherBays.length > 0 && (
        <span>
          PMT bay lain bergerak:{" "}
          {otherBays.map((other) => (
            <button
              type="button"
              key={other.bay}
              className="breaker-bay-link"
              onClick={() => onBayChange(other.bay)}
              title={`Tampilkan bay ${other.bay}`}
            >
              {other.text}
            </button>
          ))}
        </span>
      )}
    </p>
  );
}

function hasActivity(signal: DigitalSignal) {
  return signal.initialState || signal.changes.length > 0;
}

/** Whether the breaker is open while its channel is in state `high`. */
function isOpen(signal: DigitalSignal, high: boolean) {
  return signal.highMeansOpen ? high : !high;
}

/** The state right after the `index`-th change. */
function stateAfter(signal: DigitalSignal, index: number) {
  return index % 2 === 0 ? !signal.initialState : signal.initialState;
}

/** Each stretch of constant state, in ms from the start of the recording. */
function stretchesOf(signal: DigitalSignal, msPerSample: number, endMs: number) {
  const stretches: { startMs: number; endMs: number; high: boolean }[] = [];
  let high = signal.initialState;
  let startMs = 0;
  for (const change of signal.changes) {
    const atMs = change * msPerSample;
    stretches.push({ startMs, endMs: atMs, high });
    high = !high;
    startMs = atMs;
  }
  stretches.push({ startMs, endMs, high });
  return stretches;
}

/** Every stretch of every line: a breaker open, or another signal active, is a firm line. */
function traceLines(rows: TimelineRow[], msPerSample: number, endMs: number): TraceLine[] {
  return rows.flatMap(({ signal }, rowIndex) =>
    stretchesOf(signal, msPerSample, endMs).map((stretch) => {
      const active = signal.kind === "breaker" ? isOpen(signal, stretch.high) : stretch.high;
      return {
        rowIndex,
        startMs: stretch.startMs,
        endMs: stretch.endMs,
        active,
        color: active ? KIND_COLORS[signal.kind] : REST_COLOR,
      };
    }),
  );
}

/**
 * Breakers are labelled at every change; other signals where they become active. `intoNormal`
 * says whether the change returns to rest (breaker closed, signal inactive).
 */
function labelledChanges(signal: DigitalSignal, msPerSample: number) {
  return signal.changes.flatMap((change, index) => {
    const high = stateAfter(signal, index);
    if (signal.kind !== "breaker" && !high) return [];
    const intoNormal = signal.kind === "breaker" ? !isOpen(signal, high) : false;
    return [{ atMs: change * msPerSample, intoNormal }];
  });
}

/** Long name, as in the sequence of events and the notes. */
function rowTitle(signal: DigitalSignal) {
  const text = signal.signal;
  switch (signal.kind) {
    case "breaker":
      return signal.phase ? `PMT ${signal.phase}` : "PMT";
    case "trip":
      return signal.phase ? `Trip ${signal.phase}` : "Trip";
    case "reclose":
      if (text.includes("PROGRESS")) return "A/R berjalan";
      return text.includes("CLOSE") ? "A/R close" : "A/R";
    case "protection":
      if (text.includes("MAIN")) return "Proteksi utama";
      return text.includes("BACKUP") ? "Proteksi cadangan" : "Proteksi";
    case "teleprotection":
      if (text.includes("SEND")) return "Teleproteksi kirim";
      if (text.includes("RECEIVE")) return "Teleproteksi terima";
      return text.includes("DTT") ? "DTT" : "Teleproteksi";
    default:
      return text;
  }
}

/** Short name that fits the waveform rows' y axis; the label column already says PMT. */
function rowLabel(signal: DigitalSignal) {
  const text = signal.signal;
  switch (signal.kind) {
    case "breaker":
      return signal.phase ?? "PMT";
    case "trip":
      return signal.phase ? `Trip ${signal.phase}` : "Trip";
    case "reclose":
      if (text.includes("PROGRESS")) return "A/R jalan";
      return text.includes("CLOSE") ? "A/R" : "A/R sinyal";
    case "protection":
      if (text.includes("MAIN")) return "Utama";
      return text.includes("BACKUP") ? "Cadangan" : "Proteksi";
    case "teleprotection":
      if (text.includes("SEND")) return "TP kirim";
      if (text.includes("RECEIVE")) return "TP terima";
      return text.includes("DTT") ? "DTT" : "TP";
    default:
      return text.length > 9 ? `${text.slice(0, 8)}…` : text;
  }
}

/** Breakers always; trip and reclose when they act; the rest only on request. */
function timelineRows(signals: DigitalSignal[], showAll: boolean): TimelineRow[] {
  const visible = signals
    .filter((signal) =>
      signal.kind === "breaker" || (hasActivity(signal) && (showAll || MAIN_KINDS.has(signal.kind))),
    )
    .sort((left, right) =>
      KIND_ORDER.indexOf(left.kind) - KIND_ORDER.indexOf(right.kind)
      || (left.phase ? PHASE_RANK[left.phase] : 3) - (right.phase ? PHASE_RANK[right.phase] : 3)
      || left.name.localeCompare(right.name),
    );
  const seen = new Map<string, number>();
  return visible.map((signal) => {
    const base = rowLabel(signal);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { label: count > 1 ? `${base} (${count})` : base, title: rowTitle(signal), signal };
  });
}

interface SequenceEvent {
  atMs: number;
  text: string;
}

/** The bay's operations in time order: trips, breaker poles opening and closing, reclose. */
function sequenceOf(rows: TimelineRow[], msPerSample: number): SequenceEvent[] {
  const events: SequenceEvent[] = [];
  for (const { title, signal } of rows) {
    if (!MAIN_KINDS.has(signal.kind)) continue;
    signal.changes.forEach((change, index) => {
      const atMs = change * msPerSample;
      const high = stateAfter(signal, index);
      if (signal.kind !== "breaker") {
        if (high) events.push({ atMs, text: title });
        return;
      }
      if (isOpen(signal, high)) {
        events.push({ atMs, text: `${title} lepas` });
        return;
      }
      const openedMs = index > 0 ? signal.changes[index - 1] * msPerSample : null;
      events.push({
        atMs,
        text: openedMs === null
          ? `${title} masuk`
          : `${title} masuk (lepas ${formatNumber(atMs - openedMs, 1)} ms)`,
      });
    });
  }
  return events.sort((left, right) => left.atMs - right.atMs);
}

/** Breaker poles still open when the recording ends, and whether a reclose was issued first. */
function breakerNotes(rows: TimelineRow[], msPerSample: number, triggerMs: number) {
  const recloseMs = rows
    .filter((row) => row.signal.kind === "reclose")
    .flatMap((row) => row.signal.changes.filter((_, index) => stateAfter(row.signal, index)))
    .map((change) => change * msPerSample);
  const notes: string[] = [];
  for (const { title, signal } of rows) {
    if (signal.kind !== "breaker") continue;
    const last = signal.changes.length - 1;
    const endsOpen = isOpen(signal, last >= 0 ? stateAfter(signal, last) : signal.initialState);
    if (!endsOpen) continue;
    if (last < 0) {
      notes.push(`${title} lepas sepanjang rekaman`);
      continue;
    }
    const openedMs = signal.changes[last] * msPerSample;
    const reclose = recloseMs.find((atMs) => atMs > openedMs);
    notes.push(
      reclose === undefined
        ? `${title} lepas ${formatMsFromTrigger(openedMs - triggerMs, 1)}, belum masuk sampai akhir rekaman`
        : `${title} tidak masuk setelah A/R ${formatMsFromTrigger(reclose - triggerMs, 1)}`,
    );
  }
  return notes;
}

/** Other bays whose breaker moved during the recording: the fault may be on one of them. */
function movedBays(signals: DigitalSignal[], bay: string, msPerSample: number, triggerMs: number) {
  const moved = new Map<string, { phases: string[]; firstMs: number }>();
  for (const signal of signals) {
    if (signal.kind !== "breaker" || signal.bay === bay || signal.changes.length === 0) continue;
    const entry = moved.get(signal.bay) ?? { phases: [], firstMs: Infinity };
    entry.phases.push(signal.phase ?? "");
    entry.firstMs = Math.min(entry.firstMs, signal.changes[0] * msPerSample);
    moved.set(signal.bay, entry);
  }
  return [...moved].map(([name, entry]) => {
    const phases = entry.phases.sort().join("");
    return {
      bay: name,
      text: `${name} (PMT${phases ? ` ${phases}` : ""} ${formatMsFromTrigger(entry.firstMs - triggerMs, 1)})`,
    };
  });
}
