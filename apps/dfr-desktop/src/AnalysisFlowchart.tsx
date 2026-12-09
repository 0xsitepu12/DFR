import { useEffect, useRef, useState } from "react";
import { formatLikelihood, type CauseLikelihood } from "./causeLikelihood";
import {
  GROUND_IN_MIN_DURATION_MS,
  GROUND_RISE_FACTOR,
  LOADING_THRESHOLD_PERCENT,
  voltagePerUnit,
  type Criteria,
  type LightningActivity,
} from "./criteria";
import {
  branchState,
  CAUSE_LABELS,
  stateAlongPath,
  type BranchChoice,
  type CauseKey,
  type DecisionKey,
  type FaultTree,
  type FlowElementState,
} from "./faultTree";
import { formatNumber, phaseLetter } from "./formatters";
import { LightningToggle } from "./LightningToggle";
import { groundThresholdAmps, type AnalysisSettings } from "./settings";
import type { AnalysisSummary, ChecklistMetrics, HarmonicSpectrum } from "./types";
import "./AnalysisFlowchart.css";

type NodeShape = "terminal" | "process" | "decision";
type NodeSide = "left" | "right" | "top" | "bottom";

interface AnalysisFlowchartProps {
  analysis: AnalysisSummary | null;
  metrics: ChecklistMetrics | null;
  harmonics: HarmonicSpectrum | null;
  harmonicsError: string;
  criteria: Criteria;
  tree: FaultTree;
  likelihood: CauseLikelihood | null;
  settings: AnalysisSettings;
  lightningActivity: LightningActivity;
  onLightningActivityChange: (value: LightningActivity) => void;
  sample: number;
  sampleRateHz: number;
  canSaveApproved: boolean;
  onSaveApproved: () => void;
}

/**
 * The current channels whose harmonics the HEWAN box shows: the faulted phase the backend
 * judged, when there is one; otherwise the highest of the three phases.
 */
function harmonicCurrents(spectrum: HarmonicSpectrum, faultedChannel: string | null) {
  const faulted = spectrum.current.filter((channel) => channel.name === faultedChannel);
  return faulted.length > 0 ? faulted : spectrum.current;
}

function maximumOf(values: (number | null)[]) {
  const present = values.filter((value): value is number => value !== null && Number.isFinite(value));
  return present.length > 0 ? Math.max(...present) : null;
}

function maximumHarmonicPercent(spectrum: HarmonicSpectrum, faultedChannel: string | null, order: number) {
  const orderIndex = spectrum.harmonicOrders.indexOf(order);
  if (orderIndex < 0) return null;
  return maximumOf(harmonicCurrents(spectrum, faultedChannel).map((channel) => channel.harmonicPercent[orderIndex]));
}

function maximumThdPercent(spectrum: HarmonicSpectrum, faultedChannel: string | null) {
  return maximumOf(harmonicCurrents(spectrum, faultedChannel).map((channel) => channel.thdPercent));
}

function statusLabel(state: FlowElementState, outcome: boolean) {
  if (state === "static") return "";
  // Outcomes only speak up when they are the result; inactive ones stay quiet and dimmed.
  if (outcome) return state === "met" ? "Jalur aktif" : "";
  if (state === "met") return "Terpenuhi";
  if (state === "not-met") return "Tidak terpenuhi";
  return "Data kurang";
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
    { kind: "node", state: "static", label: "Di luar jalur" },
    { kind: "branch", state: "met", label: "Jalur aktif" },
    { kind: "branch", state: "not-met", label: "Jalur tidak aktif" },
    { kind: "branch", state: "unknown", label: "Data kurang" },
  ];
  // A small gap separates the box swatches from the line swatches.
  const rowY = (index: number) => y + 34 + index * 16 + (index >= 3 ? 4 : 0);
  const height = rowY(items.length - 1) - y + 14;

  return (
    <g className="analysis-flow-legend" aria-label="Keterangan warna flowchart">
      <rect className="analysis-flow-legend-box" x={x} y={y} width={width} height={height} rx={8} />
      <text className="analysis-flow-legend-title" x={x + 12} y={y + 17}>Keterangan</text>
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
  metrics,
  harmonics,
  harmonicsError,
  criteria,
  tree,
  likelihood,
  settings,
  lightningActivity,
  onLightningActivityChange,
  sample,
  sampleRateHz,
  canSaveApproved,
  onSaveApproved,
}: AnalysisFlowchartProps) {
  const flowchartRef = useRef<HTMLElement | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState("");

  useEffect(() => {
    function updateFullscreenState() {
      const active = document.fullscreenElement === flowchartRef.current;
      setIsFullscreen(active);
      if (active) setFullscreenError("");
    }

    document.addEventListener("fullscreenchange", updateFullscreenState);
    return () => document.removeEventListener("fullscreenchange", updateFullscreenState);
  }, []);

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

  // Box and branch states come from the fault tree; this component only draws them.
  const { decisions, reach, outcomes, activeOutcome } = tree;
  const nodeState = (key: DecisionKey) => stateAlongPath(reach[key], decisions[key]);
  const branch = (key: DecisionKey, choice: BranchChoice): FlowElementState =>
    stateAlongPath(reach[key], branchState(decisions[key], choice));
  const change = decisions.change;
  const changesYes = branchState(change, "yes");
  const neutralNodeState = nodeState("neutral");
  const neutralYesState = branch("neutral", "yes");
  const lightningNodeState = nodeState("lightning");
  const lightningYesState = branch("lightning", "yes");
  const rippleNodeState = nodeState("ripple");
  const rippleYesState = branch("ripple", "yes");
  const groundReach = reach.groundRise;
  const groundNodeState = nodeState("groundRise");
  const groundYesState = branch("groundRise", "yes");
  const groundNoState = branch("groundRise", "no");
  const unbalanceNodeState = nodeState("brokenConductor");
  const unbalanceYesState = branch("brokenConductor", "yes");
  const unbalanceNoState = branch("brokenConductor", "no");
  const harmonicsNodeState = nodeState("harmonics");
  const harmonicsYesState = branch("harmonics", "yes");
  const harmonicsNoState = branch("harmonics", "no");
  const loadingReach = reach.loading;
  const loadingNodeState = nodeState("loading");
  const loadingYesState = branch("loading", "yes");
  const loadingNoState = branch("loading", "no");

  // Measured values printed under each box.
  const duration = criteria.groundDuration.duration;
  const voltageRatioSummary = metrics?.voltage
    .map((channel) => {
      const perUnit = voltagePerUnit(channel);
      return `${phaseLetter(channel.name)}${formatNumber(perUnit === null ? null : perUnit * 100, 0)}`;
    })
    .join(" ") ?? "—";
  const changeParameters = metrics
    ? [`${criteria.change.changedChannels} kanal berubah · ambang ${formatNumber(settings.changeThresholdPercent, 1)}%`]
    : ["Menunggu data"];
  const neutralParameters = [
    `IN maks ${formatNumber(criteria.neutral.peakAmps, 1)} A`,
    `Ambang ${formatNumber(groundThresholdAmps(settings), 1)} A`,
  ];
  const lightningParameters = [`Input petir: ${criteria.lightning.measured.toLowerCase()}`];
  const rippleParameters = [
    ...(metrics?.voltage.map(
      (channel) => `${phaseLetter(channel.name)} ${formatNumber(channel.ripplePercent, 0)}%`,
    ) ?? ["Ripple: —"]),
    `Ambang ≥${formatNumber(settings.rippleThresholdPercent, 1)}%`,
  ];
  const groundParameters = [
    `IN ≥ ${formatNumber(duration?.thresholdAmps, 1)} A (${GROUND_RISE_FACTOR}× pra)`,
    `Durasi ${duration?.hasData ? formatNumber(duration.durationMs, 0) : "—"}/≥${GROUND_IN_MIN_DURATION_MS} ms`,
    `V% ${voltageRatioSummary}`,
  ];
  const unbalanceParameters = [
    `Unbalance ${formatNumber(criteria.unbalance.maximumUnbalancePercent, 1)}%`,
    `Arus ≤10% pra-gangguan: ${criteria.unbalance.lowCurrentPhases.map(phaseLetter).join(", ") || "—"}`,
  ];
  const faultedChannel = analysis?.faultedCurrentChannel ?? null;
  const harmonicParameters = harmonics
    ? [
      `${faultedChannel ? `${phaseLetter(faultedChannel)} ` : ""}H2/H4 ${formatNumber(maximumHarmonicPercent(harmonics, faultedChannel, 2), 1)}/${formatNumber(maximumHarmonicPercent(harmonics, faultedChannel, 4), 1)}%`,
      `H6/THD ${formatNumber(maximumHarmonicPercent(harmonics, faultedChannel, 6), 1)}/${formatNumber(maximumThdPercent(harmonics, faultedChannel), 1)}%`,
    ]
    : [harmonicsError ? "Spektrum gagal dimuat" : "Menghitung spektrum...", "H2/4/6 ≥3% · THD ≥20%"];
  const loadingParameters = [
    // Kept short: the node's lower connector runs down its centre line.
    metrics
      ? metrics.current
        .map((channel, index) => `${phaseLetter(channel.name)} ${formatNumber(criteria.loading.loadPercentByPhase[index], 0)}%`)
        .join(" ")
      : "Beban: —",
    `Ambang ${LOADING_THRESHOLD_PERCENT}%`,
  ];

  const sampleTime = formatNumber(sample / sampleRateHz, 4);
  const causeText = activeOutcome
    ? CAUSE_LABELS[activeOutcome]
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
            `Alur mengikuti flowchart analisis DFR. Status dihitung dari sampel ` +
            `${formatNumber(sample, 0)} (${sampleTime} s) dan rentang penanda di tab Grafik. ` +
            `IN diperiksa otomatis; aktivitas petir diisi manual. ` +
            `Konduktor putus dinilai dari unbalance dan penurunan arus fasa dibanding RMS pra-gangguan.`
          }
        >
          <h1>Flowchart penyebab gangguan</h1>
          <span className="analysis-flowchart-meta">
            Sampel {formatNumber(sample, 0)} · {sampleTime} s
          </span>
        </div>
        <div className="analysis-flowchart-tools">
          <div className="flowchart-lightning-control">
            <span className="flowchart-control-label">Aktivitas petir</span>
            <LightningToggle value={lightningActivity} onChange={onLightningActivityChange} />
          </div>
          <button
            type="button"
            className="button-primary flowchart-approve-button"
            onClick={onSaveApproved}
            disabled={!canSaveApproved}
            title="Simpan ringkasan analisis di arsip dalam aplikasi"
          >
            Simpan sebagai Analisa OK
          </button>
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
      {harmonicsError && (
        <p className="flowchart-data-error" role="alert">
          Tidak dapat menghitung parameter harmonik: {harmonicsError}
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
                lines={[CAUSE_LABELS.nsf]} state={outcomes.nsf} outcome percent={causePercent("nsf")} inputSide="bottom"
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
                lines={["Aktivitas petir?"]} state={lightningNodeState} yesChance={yesChance("lightning")}
                inputSide="top" outputSides={["bottom"]}
                parameters={lightningParameters}
              />
              <FlowNode
                x={740} y={345} width={130} height={64} shape="decision"
                lines={["Ripple tegangan", "tiga fasa?"]} state={rippleNodeState} yesChance={yesChance("ripple")}
                inputSide="top" outputSides={["bottom"]}
                parameters={rippleParameters}
              />
              <FlowNode
                x={650} y={640} width={130} height={48} shape="terminal"
                lines={[CAUSE_LABELS.lightning]} state={outcomes.lightning} outcome percent={causePercent("lightning")}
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
                lines={["Beban pra-gangguan", "≥ 80% In?"]} state={loadingNodeState} yesChance={yesChance("loading")}
                inputSide="left" outputSides={["top", "bottom"]}
                parameters={loadingParameters}
              />
              <FlowNode
                x={1540} y={85} width={195} height={48} shape="terminal"
                lines={[CAUSE_LABELS.flyingObject]} state={outcomes.flyingObject} outcome percent={causePercent("flyingObject")} inputSide="left"
              />
              <FlowNode
                x={1540} y={275} width={195} height={48} shape="terminal"
                lines={[CAUSE_LABELS.saggingConductor]} state={outcomes.saggingConductor} outcome percent={causePercent("saggingConductor")} inputSide="left"
              />
              <FlowNode
                x={870} y={450} width={180} height={112} shape="decision"
                lines={["IN naik ≥ 120 ms", "dan tegangan fasa", "0,6–0,9 pu?"]} state={groundNodeState} yesChance={yesChance("groundRise")}
                inputSide="top" outputSides={["bottom", "right"]}
                parameters={groundParameters}
              />
              <FlowNode
                x={870} y={640} width={180} height={48} shape="terminal"
                lines={[CAUSE_LABELS.tree]} state={outcomes.tree} outcome percent={causePercent("tree")} inputSide="top"
              />
              <FlowNode
                x={1090} y={450} width={180} height={112} shape="decision"
                lines={["Ada unbalance arus dan", "arus fasa turun mendekati", "nol pada fasa terganggu?"]} state={unbalanceNodeState} yesChance={yesChance("brokenConductor")}
                inputSide="left" outputSides={["bottom", "right"]}
                parameters={unbalanceParameters}
              />
              <FlowNode
                x={1090} y={640} width={180} height={48} shape="terminal"
                lines={[CAUSE_LABELS.brokenConductor]} state={outcomes.brokenConductor} outcome percent={causePercent("brokenConductor")} inputSide="top"
              />
              <FlowNode
                x={1310} y={450} width={180} height={112} shape="decision"
                lines={["Gangguan 1 fasa-tanah,", "harmonisa 2/4/6 ≥ 3%", "dan THD ≥ 20%?"]} state={harmonicsNodeState} yesChance={yesChance("harmonics")}
                inputSide="left" outputSides={["bottom", "right"]}
                parameters={harmonicParameters}
              />
              <FlowNode
                x={1310} y={640} width={180} height={48} shape="terminal"
                lines={[CAUSE_LABELS.animal]} state={outcomes.animal} outcome percent={causePercent("animal")} inputSide="top"
              />
              <FlowNode
                x={1540} y={450} width={195} height={48} shape="terminal"
                lines={[CAUSE_LABELS.usf]} state={outcomes.usf} outcome percent={causePercent("usf")} inputSide="left"
              />
            </g>
            <FlowLegend x={1162.5} y={532} width={195} />
          </svg>
        </div>
      </div>

      <section className="panel analysis-flowchart-result" aria-label="Hasil analisis pada sampel terpilih">
        <span><strong>Jenis gangguan</strong>{analysis?.faultType ?? "Menunggu analisis…"}</span>
        <span><strong>Penyebab</strong>{causeText}</span>
        {likelyCauses.length > 0 && (
          <span
            className="analysis-flowchart-likelihood"
            title={
              "Setiap kotak keputusan diberi peluang “Ya” dari jarak nilai terukur ke ambangnya " +
              "(tepat di ambang = 50%). Persentase penyebab adalah hasil kali peluang di sepanjang " +
              "jalurnya, sehingga totalnya 100%. Ini skor keyakinan berbasis aturan, bukan " +
              "probabilitas statistik. Input petir: Ya 90%, Tidak 5%, belum diisi 10%."
            }
          >
            <strong>Kemungkinan penyebab</strong>
            {likelyCauses.map((cause, index) => (
              <em key={cause.key} data-rank={index}>
                {cause.label} {formatLikelihood(cause.percent)}
              </em>
            ))}
          </span>
        )}
        {analysis?.animalCriteriaMet === null && (
          <span className="analysis-flowchart-result-note">Data satu siklus belum cukup untuk menilai harmonisa.</span>
        )}
      </section>
    </section>
  );
}
