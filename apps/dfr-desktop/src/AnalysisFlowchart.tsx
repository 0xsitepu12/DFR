import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChecklistMeasurementRow, LightningActivity } from "./checklist";
import { formatLikelihood, type CauseKey, type CauseLikelihood, type DecisionKey } from "./causeLikelihood";
import type { DurationMarkers } from "./WaveformChart";
import type { AnalysisSummary, ChecklistMetrics, HarmonicSpectrum } from "./types";
import "./AnalysisFlowchart.css";

type FlowState = "met" | "not-met" | "unknown";
type FlowElementState = FlowState | "static";
type BranchChoice = "yes" | "no";
type NodeShape = "terminal" | "process" | "decision";
type NodeSide = "left" | "right" | "top" | "bottom";

interface AnalysisFlowchartProps {
  analysis: AnalysisSummary | null;
  measurementRows: ChecklistMeasurementRow[];
  metrics: ChecklistMetrics | null;
  feederName: string;
  durationMarkers: DurationMarkers;
  lightningActivity: LightningActivity;
  onLightningActivityChange: (value: LightningActivity) => void;
  nominalCurrentAmps: number;
  groundThresholdAmps: number;
  rippleThresholdPercent: number;
  sample: number;
  sampleRateHz: number;
  likelihood: CauseLikelihood | null;
}

function rowState(rows: ChecklistMeasurementRow[], key: string): FlowState {
  const state = rows.find((row) => row.key === key)?.state;
  if (state === "yes") return "met";
  if (state === "no") return "not-met";
  return "unknown";
}

function allMet(states: FlowState[]): FlowState {
  if (states.includes("not-met")) return "not-met";
  if (states.includes("unknown")) return "unknown";
  return "met";
}

function anyMet(states: FlowState[]): FlowState {
  if (states.includes("met")) return "met";
  if (states.includes("unknown")) return "unknown";
  return "not-met";
}

function branchState(condition: FlowState, choice: BranchChoice): FlowState {
  if (condition === "unknown") return "unknown";
  return (condition === "met") === (choice === "yes") ? "met" : "not-met";
}

function stateAlongPath(path: FlowState, condition: FlowState): FlowElementState {
  if (path === "not-met") return "static";
  if (path === "unknown") return "unknown";
  return condition;
}

function voltageRangeState(metrics: ChecklistMetrics | null): FlowState {
  if (!metrics) return "unknown";
  const valid = metrics.voltage.filter((channel) => channel.baselineRms > Number.EPSILON);
  if (valid.some((channel) => {
    const perUnit = channel.eventRms / channel.baselineRms;
    return perUnit >= 0.6 && perUnit <= 0.9;
  })) {
    return "met";
  }
  return valid.length === metrics.voltage.length && valid.length > 0 ? "not-met" : "unknown";
}

function voltageNearZeroState(
  metrics: ChecklistMetrics | null,
  nominalCurrentAmps: number,
): FlowState {
  if (!metrics) return "unknown";

  const phasePairs = metrics.current.map((current, index) => ({
    current,
    voltage: metrics.voltage[index],
  }));
  let hasCurrentCycleData = false;
  let hasLowCurrentPhase = false;
  let hasComparableVoltage = false;

  for (const { current, voltage } of phasePairs) {
    if (!voltage) continue;
    const cycleValues = current.fundamentalRmsByCycle.filter(
      (value): value is number => value !== null,
    );
    if (cycleValues.length === 0) continue;
    hasCurrentCycleData = true;
    if (!cycleValues.some((value) => value <= nominalCurrentAmps * 0.1)) continue;
    hasLowCurrentPhase = true;
    if (voltage.baselineRms <= Number.EPSILON) continue;

    hasComparableVoltage = true;
    if (voltage.eventRms / voltage.baselineRms <= 0.1) return "met";
  }

  if (!hasCurrentCycleData || !hasLowCurrentPhase || !hasComparableVoltage) {
    return "unknown";
  }
  return "not-met";
}

function maximumHarmonicPercent(spectrum: HarmonicSpectrum | null, order: number): number | null {
  if (!spectrum) return null;
  const orderIndex = spectrum.harmonicOrders.indexOf(order);
  if (orderIndex < 0) return null;

  const values = spectrum.current
    .map((channel) => channel.harmonicPercent[orderIndex])
    .filter((value): value is number => value !== null && Number.isFinite(value));
  return values.length > 0 ? Math.max(...values) : null;
}

function maximumThdPercent(spectrum: HarmonicSpectrum | null): number | null {
  if (!spectrum) return null;
  const values = spectrum.current
    .map((channel) => channel.thdPercent)
    .filter((value): value is number => value !== null && Number.isFinite(value));
  return values.length > 0 ? Math.max(...values) : null;
}

function statusLabel(state: FlowElementState, outcome: boolean) {
  if (state === "static") return "";
  // Outcomes only speak up when they are the result; inactive ones stay quiet and dimmed.
  if (outcome) return state === "met" ? "✓ Jalur aktif" : "";
  if (state === "met") return "✓ Terpenuhi";
  if (state === "not-met") return "× Tidak terpenuhi";
  return "Data belum cukup";
}

/** "IR SIGLI" / "VR SIGLI" / "R SIGLI" → "R": the feeder name is already in the header. */
function phaseLetter(channelName: string) {
  return channelName.trim().split(/\s+/)[0].replace(/^[IV]/, "") || channelName;
}

function FlowNode({
  x,
  y,
  width,
  height,
  shape,
  lines,
  state,
  outcome = false,
  inputSide,
  extraInputSides = [],
  outputSides = [],
  extraOutputPorts = [],
  parameters = [],
  routeActive = false,
  percent = null,
  yesChance = null,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  shape: NodeShape;
  lines: string[];
  state: FlowElementState;
  outcome?: boolean;
  inputSide?: NodeSide;
  extraInputSides?: NodeSide[];
  outputSides?: NodeSide[];
  extraOutputPorts?: { side: NodeSide; offset: number }[];
  parameters?: string[];
  /** A process step on the route taken: outlined in the route colour. */
  routeActive?: boolean;
  /** Outcome boxes: how likely this cause is, 0–100. */
  percent?: number | null;
  /** Decision boxes: chance of "Ya", 0–1 (shown in the tooltip). */
  yesChance?: number | null;
}) {
  const left = x - width / 2;
  const top = y - height / 2;
  const label = statusLabel(state, outcome);
  const totalHeight = lines.length * 15 + (label ? 13 : 0);
  const firstLineY = y - totalHeight / 2 + 11;
  const textX = left + 14;
  const tooltipExtras = [
    percent !== null ? `kemungkinan ${formatLikelihood(percent)}` : "",
    yesChance !== null ? `peluang Ya ${formatLikelihood(yesChance * 100)}` : "",
  ].filter(Boolean);
  const barWidth = width - 20;
  // A bottom connector runs down the centre line, so parameters end just left of it.
  const hasBottomOutput = outputSides.includes("bottom");
  const parameterX = hasBottomOutput ? x - 8 : left + 5;
  const portPositions: Record<NodeSide, { cx: number; cy: number }> = {
    left: { cx: left, cy: y },
    right: { cx: left + width, cy: y },
    top: { cx: x, cy: top },
    bottom: { cx: x, cy: top + height },
  };

  return (
    <g
      className={`analysis-flow-node analysis-flow-node-${shape}`}
      data-state={state}
      data-outcome={outcome}
      data-route-active={routeActive || undefined}
      data-likely={percent !== null && percent >= 10 ? true : undefined}
      aria-label={`${lines.join(" ")}: ${label || "Alur analisis DFR"}${parameters.length ? `; ${parameters.join("; ")}` : ""}`}
    >
      <title>
        {`${lines.join(" ")}${label ? ` — ${label}` : ""}${tooltipExtras.length ? ` (${tooltipExtras.join(", ")})` : ""}`}
      </title>
      <rect
        className="analysis-flow-node-shape"
        x={left}
        y={top}
        width={width}
        height={height}
        rx={8}
      />
      <rect
        className="analysis-flow-node-accent"
        x={left}
        y={top + 8}
        width={3}
        height={height - 16}
        rx={1.5}
      />
      {[...(inputSide ? [inputSide] : []), ...extraInputSides].map((side) => (
        <circle
          key={`input-${side}`}
          className="analysis-flow-node-port"
          data-direction="input"
          {...portPositions[side]}
          r={4.5}
        />
      ))}
      {outputSides.map((side) => (
        <circle
          key={side}
          className="analysis-flow-node-port"
          data-direction="output"
          {...portPositions[side]}
          r={4.5}
        />
      ))}
      {extraOutputPorts.map(({ side, offset }, index) => {
        const position = portPositions[side];
        const isHorizontalSide = side === "top" || side === "bottom";
        return (
          <circle
            key={`${side}-${offset}-${index}`}
            className="analysis-flow-node-port"
            data-direction="output"
            cx={position.cx + (isHorizontalSide ? offset : 0)}
            cy={position.cy + (isHorizontalSide ? 0 : offset)}
            r={4.5}
          />
        );
      })}
      <text className="analysis-flow-node-text" textAnchor="start">
        {lines.map((line, index) => (
          <tspan key={`${line}-${index}`} x={textX} y={firstLineY + index * 15}>
            {line}
          </tspan>
        ))}
        {label && (
          <tspan
            className="analysis-flow-node-status"
            x={textX}
            y={firstLineY + lines.length * 15 + 5}
          >
            {label}
          </tspan>
        )}
      </text>
      {percent !== null && (
        <>
          <text
            className="analysis-flow-node-likelihood"
            x={left + width - 12}
            y={firstLineY}
            textAnchor="end"
          >
            {formatLikelihood(percent)}
          </text>
          <rect
            className="analysis-flow-node-likelihood-track"
            x={left + 10}
            y={top + height - 4}
            width={barWidth}
            height={2}
            rx={1}
          />
          <rect
            className="analysis-flow-node-likelihood-bar"
            x={left + 10}
            y={top + height - 4}
            width={barWidth * Math.min(Math.max(percent, 0), 100) / 100}
            height={2}
            rx={1}
          />
        </>
      )}
      {parameters.length > 0 && (
        <text
          className="analysis-flow-node-parameters"
          textAnchor={hasBottomOutput ? "end" : "start"}
        >
          {parameters.map((parameter, index) => (
            <tspan
              key={`${parameter}-${index}`}
              x={parameterX}
              y={top + height + 13 + index * 11}
            >
              {parameter}
            </tspan>
          ))}
        </text>
      )}
    </g>
  );
}

function FlowBranch({
  d,
  state,
  label,
  labelX,
  labelY,
}: {
  d: string;
  state: FlowElementState;
  label?: string;
  labelX?: number;
  labelY?: number;
}) {
  return (
    <g className="analysis-flow-branch" data-state={state}>
      <path d={d} />
      {label && (
        <text className="analysis-flow-branch-label" x={labelX} y={labelY} textAnchor="middle">
          {label}
        </text>
      )}
    </g>
  );
}

/** Single column, as wide as the outcome column it sits under. */
function FlowLegend({ x, y, width }: { x: number; y: number; width: number }) {
  const items: { kind: "node" | "branch"; state: FlowElementState; label: string }[] = [
    { kind: "node", state: "met", label: "Terpenuhi" },
    { kind: "node", state: "not-met", label: "Tidak terpenuhi" },
    { kind: "node", state: "static", label: "Belum dinilai" },
    { kind: "branch", state: "met", label: "Jalur dilalui" },
    { kind: "branch", state: "not-met", label: "Tidak dilalui" },
    { kind: "branch", state: "unknown", label: "Data belum cukup" },
  ];
  // A small gap separates the box swatches from the line swatches.
  const rowY = (index: number) => y + 34 + index * 16 + (index >= 3 ? 4 : 0);
  const height = rowY(items.length - 1) - y + 14;

  return (
    <g className="analysis-flow-legend" aria-label="Keterangan warna flowchart">
      <rect className="analysis-flow-legend-box" x={x} y={y} width={width} height={height} rx={8} />
      <text className="analysis-flow-legend-title" x={x + 12} y={y + 17}>KETERANGAN</text>
      <text className="analysis-flow-legend-note" x={x + width - 12} y={y + 17} textAnchor="end">
        Y = Ya · T = Tidak
      </text>
      {items.map(({ kind, state, label }, index) => (
        <g key={`${kind}-${state}`}>
          {kind === "node" ? (
            <g className="analysis-flow-node analysis-flow-node-decision" data-state={state}>
              <rect className="analysis-flow-node-shape" x={x + 14} y={rowY(index) - 5} width={16} height={10} rx={3} />
            </g>
          ) : (
            <g className="analysis-flow-branch" data-state={state}>
              <path d={`M${x + 12} ${rowY(index)} H${x + 32}`} />
            </g>
          )}
          <text className="analysis-flow-legend-text" x={x + 40} y={rowY(index) + 3.5}>{label}</text>
        </g>
      ))}
    </g>
  );
}

export function AnalysisFlowchart({
  analysis,
  measurementRows,
  metrics,
  feederName,
  durationMarkers,
  lightningActivity,
  onLightningActivityChange,
  nominalCurrentAmps,
  groundThresholdAmps,
  rippleThresholdPercent,
  sample,
  sampleRateHz,
  likelihood,
}: AnalysisFlowchartProps) {
  const flowchartRef = useRef<HTMLElement | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState("");
  const [harmonicSpectrum, setHarmonicSpectrum] = useState<HarmonicSpectrum | null>(null);
  const [harmonicSpectrumError, setHarmonicSpectrumError] = useState("");
  const eventStartSample = Math.round(durationMarkers[0] * sampleRateHz / 1000);
  const eventEndSample = Math.round(durationMarkers[1] * sampleRateHz / 1000);

  useEffect(() => {
    function updateFullscreenState() {
      const active = document.fullscreenElement === flowchartRef.current;
      setIsFullscreen(active);
      if (active) setFullscreenError("");
    }

    document.addEventListener("fullscreenchange", updateFullscreenState);
    return () => document.removeEventListener("fullscreenchange", updateFullscreenState);
  }, []);

  useEffect(() => {
    let active = true;
    setHarmonicSpectrum(null);
    setHarmonicSpectrumError("");

    if (!feederName) return;

    invoke<HarmonicSpectrum>("measure_harmonics", {
      feederName,
      eventStartSample,
      eventEndSample,
    })
      .then((result) => {
        if (active) setHarmonicSpectrum(result);
      })
      .catch((reason: unknown) => {
        if (active) setHarmonicSpectrumError(String(reason));
      });

    return () => {
      active = false;
    };
  }, [eventEndSample, eventStartSample, feederName]);

  async function toggleFullscreen() {
    const element = flowchartRef.current;
    if (!element) return;

    try {
      if (document.fullscreenElement === element) {
        await document.exitFullscreen();
      } else {
        await element.requestFullscreen();
      }
    } catch (reason) {
      setFullscreenError(String(reason));
    }
  }

  const change = rowState(measurementRows, "change-summary");
  const neutral = rowState(measurementRows, "neutral-current");
  // Lightning and 3-phase ripple are two parallel checks below "Terdapat IN?"; either one
  // leads to PETIR (lightning can occur without ripple). Lightning is a manual confirmation:
  // "Belum diisi" counts as not confirmed.
  const lightning: FlowState = lightningActivity === "yes" ? "met" : "not-met";
  const ripple = rowState(measurementRows, "ripple-three-phase");
  const rowsByKey = useMemo(
    () => new Map(measurementRows.map((row) => [row.key, row])),
    [measurementRows],
  );
  const formatParameterNumber = (value: number | null | undefined, digits = 1) =>
    value === null || value === undefined || !Number.isFinite(value)
      ? "—"
      : value.toLocaleString("id-ID", { maximumFractionDigits: digits });
  const maximumGroundMagnitude = metrics?.groundFundamentalMagnitudeByCycle.reduce<number | null>(
    (maximum, value) => value === null ? maximum : Math.max(maximum ?? value, value),
    null,
  ) ?? null;
  // Same full-recording series the IN duration check uses, so the node's values agree.
  const maximumGroundRms = metrics?.groundFundamentalRmsByCycleFullRecord.reduce<number | null>(
    (maximum, value) => value === null ? maximum : Math.max(maximum ?? value, value),
    null,
  ) ?? null;
  const maximumGroundPu =
    maximumGroundRms === null || nominalCurrentAmps <= Number.EPSILON
      ? null
      : maximumGroundRms / nominalCurrentAmps;
  const ripplePhaseParameters = metrics?.voltage.map((channel) =>
    `${phaseLetter(channel.name)} ${formatParameterNumber(channel.ripplePercent, 0)}%`,
  ) ?? [];
  const changeMatch = rowsByKey.get("change-summary")?.result.match(
    /^(\d+) fasa melewati ambang (.+)$/,
  );
  const groundDurationResult = rowsByKey.get("ground-duration")?.result;
  const groundDurationMatch = groundDurationResult?.match(
    /^([\d.,]+) ms · syarat ≥([\d.,]+) ms$/,
  );
  const unbalanceParts = rowsByKey.get("current-unbalance")?.result.split(" · ") ?? [];
  const unbalancePhaseMatch = unbalanceParts[1]?.match(/^(.+?) ≤10%/);
  const voltageRatioSummary = metrics?.voltage.map((channel) => {
    const ratio =
      channel.baselineRms > Number.EPSILON
        ? channel.eventRms / channel.baselineRms * 100
        : null;
    return `${phaseLetter(channel.name)}${formatParameterNumber(ratio, 0)}`;
  }).join(" ") ?? "—";
  const loadingPhaseParameters = metrics && nominalCurrentAmps > Number.EPSILON
    ? metrics.current.map((channel) =>
      `${phaseLetter(channel.name)} ${formatParameterNumber(channel.baselineRms / nominalCurrentAmps * 100, 0)}%`,
    )
    : [];
  const lightningActivityLabel =
    lightningActivity === "yes" ? "Ya" : lightningActivity === "no" ? "Tidak" : "Belum";
  const changeParameters = changeMatch
    ? [`${changeMatch[1]} fasa · ambang ${changeMatch[2]}`]
    : ["Menunggu data"];
  const rippleParameters = [
    ...(ripplePhaseParameters.length > 0 ? ripplePhaseParameters : ["Ripple: —"]),
    `Ambang ≥${rippleThresholdPercent}%`,
  ];
  const lightningParameters = [`Input: ${lightningActivityLabel}`];
  const neutralParameters = [
    `IN max ${formatParameterNumber(maximumGroundMagnitude)} A`,
    `Ambang ${formatParameterNumber(groundThresholdAmps)} A`,
  ];
  const loadingParameters = loadingPhaseParameters.length > 0
    ? [
      // Kept short: the node's lower connector runs down its centre line.
      loadingPhaseParameters.join(" "),
      "Ambang 80%",
    ]
    : ["Beban: —", "Ambang 80%"];
  const groundParameters = [
    `IN max ${formatParameterNumber(maximumGroundPu, 2)} pu`,
    `Durasi ${groundDurationMatch?.[1] ?? "—"}/≥${groundDurationMatch?.[2] ?? "120"} ms`,
  ];
  const unbalanceParameters = [
    `Unbal ${unbalanceParts[0] ?? "—"}`,
    `I≤10%: ${unbalancePhaseMatch && !unbalancePhaseMatch[1].startsWith("tidak")
      ? unbalancePhaseMatch[1].split(/,\s*/).map(phaseLetter).join(", ")
      : "—"}`,
    `V% ${voltageRatioSummary}`,
  ];
  const harmonicParameters = harmonicSpectrum
    ? [
      `H2/H4 ${formatParameterNumber(maximumHarmonicPercent(harmonicSpectrum, 2), 1)}/${formatParameterNumber(maximumHarmonicPercent(harmonicSpectrum, 4), 1)}%`,
      `H6/THD ${formatParameterNumber(maximumHarmonicPercent(harmonicSpectrum, 6), 1)}/${formatParameterNumber(maximumThdPercent(harmonicSpectrum), 1)}%`,
    ]
    : [harmonicSpectrumError ? "Spektrum gagal dimuat" : "Menghitung spektrum...", "H2/4/6 ≥3% · THD ≥20%"];
  const groundRise = allMet([
    rowState(measurementRows, "ground-duration"),
    voltageRangeState(metrics),
  ]);
  const unbalanceAndVoltageDrop = allMet([
    rowState(measurementRows, "current-unbalance"),
    voltageNearZeroState(metrics, nominalCurrentAmps),
  ]);
  const loading = rowState(measurementRows, "pre-fault-loading");
  const harmonics: FlowState =
    analysis === null
      ? "unknown"
      : analysis.animalCriteriaMet === null
        ? "unknown"
        : analysis.animalCriteriaMet
          ? "met"
          : "not-met";

  const changesYes = branchState(change, "yes");
  const lightningYes = branchState(lightning, "yes");
  const lightningNo = branchState(lightning, "no");
  const rippleYes = branchState(ripple, "yes");
  const rippleNo = branchState(ripple, "no");
  const neutralYes = branchState(neutral, "yes");
  const neutralNo = branchState(neutral, "no");
  const groundYes = branchState(groundRise, "yes");
  const groundNo = branchState(groundRise, "no");
  const unbalanceYes = branchState(unbalanceAndVoltageDrop, "yes");
  const unbalanceNo = branchState(unbalanceAndVoltageDrop, "no");
  const harmonicsYes = branchState(harmonics, "yes");
  const harmonicsNo = branchState(harmonics, "no");
  const loadingYes = branchState(loading, "yes");
  const loadingNo = branchState(loading, "no");

  const neutralReach = changesYes;
  const neutralNodeState = stateAlongPath(neutralReach, neutral);
  const neutralYesState = stateAlongPath(neutralReach, neutralYes);
  const lightningReach = allMet([neutralReach, neutralYes]);
  const lightningNodeState = stateAlongPath(lightningReach, lightning);
  const lightningYesState = stateAlongPath(lightningReach, lightningYes);
  const rippleNodeState = stateAlongPath(lightningReach, ripple);
  const rippleYesState = stateAlongPath(lightningReach, rippleYes);
  const groundReach = allMet([lightningReach, lightningNo, rippleNo]);
  const groundNodeState = stateAlongPath(groundReach, groundRise);
  const groundYesState = stateAlongPath(groundReach, groundYes);
  const groundNoState = stateAlongPath(groundReach, groundNo);
  const unbalanceReach = allMet([groundReach, groundNo]);
  const unbalanceNodeState = stateAlongPath(unbalanceReach, unbalanceAndVoltageDrop);
  const unbalanceYesState = stateAlongPath(unbalanceReach, unbalanceYes);
  const unbalanceNoState = stateAlongPath(unbalanceReach, unbalanceNo);
  const harmonicsReach = allMet([unbalanceReach, unbalanceNo]);
  const harmonicsNodeState = stateAlongPath(harmonicsReach, harmonics);
  const harmonicsYesState = stateAlongPath(harmonicsReach, harmonicsYes);
  const harmonicsNoState = stateAlongPath(harmonicsReach, harmonicsNo);
  const loadingReach = allMet([neutralReach, neutralNo]);
  const loadingNodeState = stateAlongPath(loadingReach, loading);
  const loadingYesState = stateAlongPath(loadingReach, loadingYes);
  const loadingNoState = stateAlongPath(loadingReach, loadingNo);

  const outcomes = {
    nsf: branchState(change, "no"),
    lightning: anyMet([
      allMet([lightningReach, lightningYes]),
      allMet([lightningReach, rippleYes]),
    ]),
    tree: allMet([groundReach, groundYes]),
    brokenConductor: allMet([groundReach, groundNo, unbalanceYes]),
    animal: allMet([
      groundReach,
      groundNo,
      unbalanceNo,
      harmonicsYes,
    ]),
    usf: allMet([
      groundReach,
      groundNo,
      unbalanceNo,
      harmonicsNo,
    ]),
    saggingConductor: allMet([loadingReach, loadingYes]),
    flyingObject: allMet([loadingReach, loadingNo]),
  };
  const sampleTime = (sample / sampleRateHz).toFixed(4);
  // The flowchart's own result: the paths are exclusive, so at most one outcome is met.
  // (The backend cause only recognises "Hewan", so it would contradict the chart.)
  const outcomeLabels: Record<CauseKey, string> = {
    nsf: "NSF",
    lightning: "Petir",
    tree: "Pohon",
    brokenConductor: "Konduktor putus",
    animal: "Hewan",
    usf: "USF",
    saggingConductor: "Sagging konduktor",
    flyingObject: "Flying object",
  };
  const activeOutcome = (Object.keys(outcomes) as CauseKey[]).find(
    (key) => outcomes[key] === "met",
  );
  const causeText = activeOutcome
    ? outcomeLabels[activeOutcome]
    : analysis
      ? "Belum dapat ditentukan (data belum cukup)"
      : "Menunggu hasil analisis";
  // Percentages need the measurements; without them every box would just read 50%.
  const showLikelihood = likelihood !== null && metrics !== null;
  const causePercent = (key: CauseKey) => (showLikelihood ? likelihood.percent[key] : null);
  const yesChance = (key: DecisionKey) => (showLikelihood ? likelihood.decisions[key] : null);
  const likelyCauses = showLikelihood
    ? likelihood.ranked.filter((cause) => cause.percent >= 1).slice(0, 3)
    : [];

  return (
    <section ref={flowchartRef} className="page-content analysis-flowchart-page">
      <header className="panel analysis-flowchart-header">
        <div
          className="analysis-flowchart-title"
          title={
            `Alur mengikuti flowchart aset. Status diperbarui dari pengukuran pada sampel ` +
            `${sample.toLocaleString("id-ID")} (${sampleTime} s) dan rentang kejadian terpilih. ` +
            `IN diperiksa otomatis; jika ada IN, aktivitas petir dikonfirmasi sebelum pemeriksaan lanjutan. ` +
            `Tegangan pu dibandingkan dengan nilai pra-gangguan; “mendekati nol” berarti ≤10%.`
          }
        >
          <h1>Flowchart penyebab gangguan</h1>
          <span className="analysis-flowchart-meta">
            Sampel {sample.toLocaleString("id-ID")} · {sampleTime} s
          </span>
        </div>
        <div className="analysis-flowchart-tools">
          <div className="flowchart-lightning-control">
            <span className="flowchart-control-label">Petir?</span>
            <div className="flowchart-lightning-options" role="group" aria-label="Aktivitas petir">
              {([
                ["yes", "Ya"],
                ["no", "Tidak"],
                ["unset", "—"],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  title={value === "unset" ? "Belum diisi" : `Aktivitas petir: ${label}`}
                  className={lightningActivity === value ? "selected" : ""}
                  aria-pressed={lightningActivity === value}
                  onClick={() => onLightningActivityChange(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            className="button-subtle flowchart-fullscreen-button"
            aria-pressed={isFullscreen}
            onClick={toggleFullscreen}
          >
            {isFullscreen ? "Keluar layar penuh" : "Layar penuh"}
          </button>
        </div>
      </header>
      {fullscreenError && (
        <p className="flowchart-fullscreen-error" role="alert">
          Tidak dapat membuka layar penuh: {fullscreenError}
        </p>
      )}
      {harmonicSpectrumError && (
        <p className="flowchart-data-error" role="alert">
          Tidak dapat menghitung parameter harmonik: {harmonicSpectrumError}
        </p>
      )}

      <div className="panel analysis-flowchart-panel">
        <div
          className="analysis-flowchart-scroll"
          tabIndex={0}
          aria-label="Flowchart analisis DFR"
        >
          <svg
            className="analysis-flowchart-svg"
            viewBox="0 48 1420 628"
            role="group"
            aria-label="Flowchart analisis gangguan DFR"
            aria-describedby="analysis-flowchart-description"
          >
            <desc id="analysis-flowchart-description">
              Diagram bercabang untuk mengenali NSF, petir, pohon, konduktor putus, hewan,
              USF, sagging konduktor, dan flying object. Warna mengikuti hasil pengukuran.
            </desc>
            {/* Grid: decision columns at 870/1090/1310, outcome column at 1540, 195 wide (pre-translate). */}
            <FlowBranch d="M10 200 H55" state="met" />
            <g transform="translate(-280 0)">
              <FlowBranch d="M505 200 H577" state={changesYes} label="Y" labelX={524} labelY={192} />
              <FlowBranch d="M420 157 V109" state={branchState(change, "no")} label="T" labelX={432} labelY={136} />
              {/* "Terdapat IN?" Y splits into the two parallel lightning checks. */}
              <FlowBranch d="M650 243 V285 H560 V313" state={neutralYesState} label="Y" labelX={662} labelY={268} />
              <FlowBranch d="M650 285 H740 V313" state={neutralYesState} />
              {/* Each check feeds PETIR on its own. */}
              <FlowBranch d="M560 377 V640 H585" state={lightningYesState} label="Y" labelX={572} labelY={512} />
              <FlowBranch d="M740 377 V640 H715" state={rippleYesState} label="Y" labelX={752} labelY={512} />
              <FlowBranch
                d="M723 220 H870 V394"
                state={stateAlongPath(groundReach, "met")}
                label="Y"
                labelX={745}
                labelY={212}
              />
              <FlowBranch
                d="M723 180 H1010"
                state={stateAlongPath(loadingReach, "met")}
                label="T"
                labelX={745}
                labelY={172}
              />
              <FlowBranch d="M1170 180 H1220" state={stateAlongPath(loadingReach, "met")} />
              <FlowBranch d="M1310 137 V85 H1442" state={loadingNoState} label="T" labelX={1322} labelY={114} />
              <FlowBranch d="M1310 223 V275 H1442" state={loadingYesState} label="Y" labelX={1322} labelY={252} />
              <FlowBranch d="M870 506 V616" state={groundYesState} label="Y" labelX={882} labelY={565} />
              <FlowBranch d="M960 450 H1000" state={groundNoState} label="T" labelX={980} labelY={442} />
              <FlowBranch d="M1090 506 V616" state={unbalanceYesState} label="Y" labelX={1102} labelY={565} />
              <FlowBranch d="M1180 450 H1220" state={unbalanceNoState} label="T" labelX={1200} labelY={442} />
              <FlowBranch d="M1310 506 V616" state={harmonicsYesState} label="Y" labelX={1322} labelY={565} />
              <FlowBranch d="M1400 450 H1442" state={harmonicsNoState} label="T" labelX={1421} labelY={442} />

              <FlowNode
                x={420} y={200} width={170} height={86} shape="decision"
                lines={["Ada perubahan", "arus dan tegangan?"]} state={change} yesChance={yesChance("change")}
                inputSide="left" outputSides={["top", "right"]}
                parameters={changeParameters}
              />
              <FlowNode
                x={420} y={85} width={170} height={48} shape="terminal"
                lines={["NSF"]} state={outcomes.nsf} outcome percent={causePercent("nsf")} inputSide="bottom"
              />
              <FlowNode
                x={650} y={200} width={145} height={86} shape="decision"
                lines={["Terdapat IN?"]} state={neutralNodeState} yesChance={yesChance("neutral")}
                inputSide="left" outputSides={["bottom"]}
                extraOutputPorts={[
                  { side: "right", offset: -20 },
                  { side: "right", offset: 20 },
                ]}
                parameters={neutralParameters}
              />
              <FlowNode
                x={560} y={345} width={130} height={64} shape="decision"
                lines={["Aktivitas", "petir?"]} state={lightningNodeState} yesChance={yesChance("lightning")}
                inputSide="top" outputSides={["bottom"]}
                parameters={lightningParameters}
              />
              <FlowNode
                x={740} y={345} width={130} height={64} shape="decision"
                lines={["Ripple", "3 fasa?"]} state={rippleNodeState} yesChance={yesChance("ripple")}
                inputSide="top" outputSides={["bottom"]}
                parameters={rippleParameters}
              />
              <FlowNode
                x={650} y={640} width={130} height={48} shape="terminal"
                lines={["PETIR"]} state={outcomes.lightning} outcome percent={causePercent("lightning")}
                inputSide="left" extraInputSides={["right"]}
              />
              <FlowNode
                x={1090} y={180} width={160} height={68} shape="process"
                lines={["Lihat arus", "pra-gangguan"]} state="static"
                routeActive={loadingReach === "met"}
                inputSide="left" outputSides={["right"]}
              />
              <FlowNode
                x={1310} y={180} width={180} height={86} shape="decision"
                lines={["Beban fasa", "≥80% pra-gangguan?"]} state={loadingNodeState} yesChance={yesChance("loading")}
                inputSide="left" outputSides={["top", "bottom"]}
                parameters={loadingParameters}
              />
              <FlowNode
                x={1540} y={85} width={195} height={48} shape="terminal"
                lines={["FLYING OBJECT"]} state={outcomes.flyingObject} outcome percent={causePercent("flyingObject")} inputSide="left"
              />
              <FlowNode
                x={1540} y={275} width={195} height={48} shape="terminal"
                lines={["SAGGING KONDUKTOR"]} state={outcomes.saggingConductor} outcome percent={causePercent("saggingConductor")} inputSide="left"
              />
              <FlowNode
                x={870} y={450} width={180} height={112} shape="decision"
                lines={["IN 0,6–0,9 pu", "≥120 ms dan", "tegangan fasa", "0,6–0,9 pu?"]} state={groundNodeState} yesChance={yesChance("groundRise")}
                inputSide="top" outputSides={["bottom", "right"]}
                parameters={groundParameters}
              />
              <FlowNode
                x={870} y={640} width={180} height={48} shape="terminal"
                lines={["POHON"]} state={outcomes.tree} outcome percent={causePercent("tree")} inputSide="top"
              />
              <FlowNode
                x={1090} y={450} width={180} height={112} shape="decision"
                lines={["Unbalance arus dan", "tegangan fasa turun", "mendekati nol?"]} state={unbalanceNodeState} yesChance={yesChance("unbalance")}
                inputSide="left" outputSides={["bottom", "right"]}
                parameters={unbalanceParameters}
              />
              <FlowNode
                x={1090} y={640} width={180} height={48} shape="terminal"
                lines={["KONDUKTOR PUTUS"]} state={outcomes.brokenConductor} outcome percent={causePercent("brokenConductor")} inputSide="top"
              />
              <FlowNode
                x={1310} y={450} width={180} height={112} shape="decision"
                lines={["Gangguan 1 fasa tanah;", "harmonik arus 2/4/6", "≥3%, THD ≥20%?"]} state={harmonicsNodeState} yesChance={yesChance("harmonics")}
                inputSide="left" outputSides={["bottom", "right"]}
                parameters={harmonicParameters}
              />
              <FlowNode
                x={1310} y={640} width={180} height={48} shape="terminal"
                lines={["HEWAN"]} state={outcomes.animal} outcome percent={causePercent("animal")} inputSide="top"
              />
              <FlowNode
                x={1540} y={450} width={195} height={48} shape="terminal"
                lines={["USF"]} state={outcomes.usf} outcome percent={causePercent("usf")} inputSide="left"
              />
            </g>
            <FlowLegend x={1162.5} y={532} width={195} />
          </svg>
        </div>
      </div>

      <section className="panel analysis-flowchart-result" aria-label="Hasil analisis pada sampel terpilih">
        <span><strong>Pola listrik</strong>{analysis?.faultType ?? "Menunggu analisis..."}</span>
        <span><strong>Penyebab</strong>{causeText}</span>
        {likelyCauses.length > 0 && (
          <span
            className="analysis-flowchart-likelihood"
            title={
              "Tiap kotak keputusan diberi peluang Ya dari seberapa jauh nilai ukur melewati " +
              "ambangnya (tepat di ambang = 50%). Persentase penyebab = perkalian peluang di " +
              "sepanjang jalurnya, jadi totalnya 100%. Ini skor keyakinan berbasis aturan, " +
              "bukan statistik. Petir manual: Ya 90%, Tidak 5%, belum diisi 10%."
            }
          >
            <strong>Kemungkinan</strong>
            {likelyCauses.map((cause, index) => (
              <em key={cause.key} data-rank={index}>
                {cause.label} {formatLikelihood(cause.percent)}
              </em>
            ))}
          </span>
        )}
        {analysis?.animalCriteriaMet === null && (
          <span className="analysis-flowchart-result-note">Data satu siklus belum cukup untuk menilai harmonik.</span>
        )}
      </section>
    </section>
  );
}
