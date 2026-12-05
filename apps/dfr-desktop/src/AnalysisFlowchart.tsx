import { useEffect, useRef, useState } from "react";
import type { ChecklistMeasurementRow, LightningActivity } from "./checklist";
import type { AnalysisSummary, ChecklistMetrics } from "./types";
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
  lightningActivity: LightningActivity;
  onLightningActivityChange: (value: LightningActivity) => void;
  nominalCurrentAmps: number;
  sample: number;
  sampleRateHz: number;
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

function branchState(condition: FlowState, choice: BranchChoice): FlowState {
  if (condition === "unknown") return "unknown";
  return (condition === "met") === (choice === "yes") ? "met" : "not-met";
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

function statusLabel(state: FlowElementState, outcome: boolean) {
  if (state === "static") return "";
  if (state === "met") return outcome ? "✓ Jalur aktif" : "✓ Terpenuhi";
  if (state === "not-met") return outcome ? "Jalur belum aktif" : "× Tidak terpenuhi";
  return "Data belum cukup";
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
  outputSides = [],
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
  outputSides?: NodeSide[];
}) {
  const left = x - width / 2;
  const top = y - height / 2;
  const label = statusLabel(state, outcome);
  const totalHeight = lines.length * 15 + (label ? 13 : 0);
  const firstLineY = y - totalHeight / 2 + 11;
  const textX = left + 14;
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
      aria-label={`${lines.join(" ")}: ${label || "Alur analisis DFR"}`}
    >
      <title>{`${lines.join(" ")}${label ? ` — ${label}` : ""}`}</title>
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
      {inputSide && (
        <circle className="analysis-flow-node-port" data-direction="input" {...portPositions[inputSide]} r={4.5} />
      )}
      {outputSides.map((side) => (
        <circle
          key={side}
          className="analysis-flow-node-port"
          data-direction="output"
          {...portPositions[side]}
          r={4.5}
        />
      ))}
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
      <path d={d} markerEnd={`url(#analysis-flow-arrow-${state})`} />
      {label && (
        <text className="analysis-flow-branch-label" x={labelX} y={labelY} textAnchor="middle">
          {label}
        </text>
      )}
    </g>
  );
}

export function AnalysisFlowchart({
  analysis,
  measurementRows,
  metrics,
  lightningActivity,
  onLightningActivityChange,
  nominalCurrentAmps,
  sample,
  sampleRateHz,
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

  const change = rowState(measurementRows, "change-summary");
  const neutral = rowState(measurementRows, "neutral-current");
  const lightning = allMet([
    rowState(measurementRows, "lightning"),
    neutral,
    rowState(measurementRows, "ripple-three-phase"),
  ]);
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

  const outcomes = {
    nsf: branchState(change, "no"),
    lightning: allMet([changesYes, lightningYes]),
    tree: allMet([changesYes, lightningNo, neutralYes, groundYes]),
    brokenConductor: allMet([changesYes, lightningNo, neutralYes, groundNo, unbalanceYes]),
    animal: allMet([
      changesYes,
      lightningNo,
      neutralYes,
      groundNo,
      unbalanceNo,
      harmonicsYes,
    ]),
    usf: allMet([
      changesYes,
      lightningNo,
      neutralYes,
      groundNo,
      unbalanceNo,
      harmonicsNo,
    ]),
    saggingConductor: allMet([changesYes, lightningNo, neutralNo, loadingYes]),
    flyingObject: allMet([changesYes, lightningNo, neutralNo, loadingNo]),
  };
  const sampleTime = (sample / sampleRateHz).toFixed(4);
  const causeText = analysis?.cause ?? "Menunggu hasil analisis";

  return (
    <section ref={flowchartRef} className="page-content analysis-flowchart-page">
      <header className="panel analysis-flowchart-header">
        <div>
          <div className="eyebrow">ALUR ANALISIS DFR</div>
          <h1>Flowchart penyebab gangguan</h1>
          <p>
            Alur mengikuti flowchart aset. Status diperbarui dari pengukuran pada sampel{" "}
            {sample.toLocaleString("id-ID")} ({sampleTime} s) dan rentang kejadian terpilih.
            Tegangan pu dibandingkan dengan nilai pra-gangguan; “mendekati nol” berarti ≤10%.
          </p>
        </div>
        <div className="analysis-flowchart-tools">
          <button
            type="button"
            className="button-subtle flowchart-fullscreen-button"
            aria-pressed={isFullscreen}
            onClick={toggleFullscreen}
          >
            {isFullscreen ? "Keluar layar penuh" : "Layar penuh"}
          </button>
          <div className="flowchart-lightning-control">
            <span className="flowchart-control-label">Aktivitas petir?</span>
            <div className="flowchart-lightning-options" role="group" aria-label="Aktivitas petir">
              {([
                ["yes", "Ya"],
                ["no", "Tidak"],
                ["unset", "Belum diisi"],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={lightningActivity === value ? "selected" : ""}
                  aria-pressed={lightningActivity === value}
                  onClick={() => onLightningActivityChange(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="analysis-flow-legend" aria-label="Keterangan status">
            <span><i className="flow-legend-dot met" />Terpenuhi / jalur aktif</span>
            <span><i className="flow-legend-dot not-met" />Tidak terpenuhi</span>
            <span><i className="flow-legend-dot unknown" />Data belum cukup</span>
          </div>
        </div>
      </header>
      {fullscreenError && (
        <p className="flowchart-fullscreen-error" role="alert">
          Tidak dapat membuka layar penuh: {fullscreenError}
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
            viewBox="0 0 1420 680"
            role="group"
            aria-label="Flowchart analisis gangguan DFR"
            aria-describedby="analysis-flowchart-description"
          >
            <desc id="analysis-flowchart-description">
              Diagram bercabang untuk mengenali NSF, petir, pohon, konduktor putus, hewan,
              USF, sagging konduktor, dan flying object. Warna mengikuti hasil pengukuran.
            </desc>
            <defs>
              {(["static", "met", "not-met", "unknown"] as const).map((state) => (
                <marker
                  key={state}
                  id={`analysis-flow-arrow-${state}`}
                  markerWidth="8"
                  markerHeight="8"
                  refX="8"
                  refY="4"
                  orient="auto"
                  markerUnits="userSpaceOnUse"
                >
                  <path d="M0,0 L8,4 L0,8 Z" />
                </marker>
              ))}
            </defs>

            <FlowBranch d="M10 230 H55" state="static" />
            <g transform="translate(-280 0)">
              <FlowBranch d="M505 230 H532" state={changesYes} label="Y" labelX={516} labelY={218} />
              <FlowBranch d="M420 187 V108" state={branchState(change, "no")} label="T" labelX={434} labelY={153} />
              <FlowBranch
                d="M635 278 V396"
                state={lightningYes}
                label="Y"
                labelX={620}
                labelY={345}
              />
              <FlowBranch d="M738 230 H777" state={lightningNo} label="T" labelX={756} labelY={218} />
              <FlowBranch d="M850 271 V394" state={neutralYes} label="Y" labelX={866} labelY={330} />
              <FlowBranch d="M923 230 H940" state={neutralNo} label="T" labelX={932} labelY={218} />
              <FlowBranch d="M1100 230 H1135" state="static" />
              <FlowBranch d="M1230 182 V115 H1402" state={loadingNo} label="T" labelX={1247} labelY={145} />
              <FlowBranch d="M1230 278 V315 H1392" state={loadingYes} label="Y" labelX={1247} labelY={308} />
              <FlowBranch d="M850 506 V616" state={groundYes} label="Y" labelX={866} labelY={557} />
              <FlowBranch d="M940 450 H1000" state={groundNo} label="T" labelX={970} labelY={438} />
              <FlowBranch d="M1090 498 V616" state={unbalanceYes} label="Y" labelX={1106} labelY={557} />
              <FlowBranch d="M1180 450 H1310" state={unbalanceNo} label="T" labelX={1245} labelY={438} />
              <FlowBranch d="M1400 498 V616" state={harmonicsYes} label="Y" labelX={1416} labelY={557} />
              <FlowBranch d="M1490 450 H1560" state={harmonicsNo} label="T" labelX={1525} labelY={438} />

              <FlowNode
                x={420} y={230} width={170} height={86} shape="decision"
                lines={["Ada perubahan", "arus dan tegangan?"]} state={change}
                inputSide="left" outputSides={["top", "right"]}
              />
              <FlowNode
                x={420} y={85} width={125} height={46} shape="terminal"
                lines={["NSF"]} state={outcomes.nsf} outcome inputSide="bottom"
              />
              <FlowNode
                x={635} y={230} width={205} height={96} shape="decision"
                lines={["Aktivitas petir,", "muncul IN dan", "ripple 3 fasa?"]} state={lightning}
                inputSide="left" outputSides={["bottom", "right"]}
              />
              <FlowNode
                x={635} y={420} width={110} height={48} shape="terminal"
                lines={["PETIR"]} state={outcomes.lightning} outcome inputSide="top"
              />
              <FlowNode
                x={850} y={230} width={145} height={82} shape="decision"
                lines={["Terdapat IN?"]} state={neutral}
                inputSide="left" outputSides={["bottom", "right"]}
              />
              <FlowNode
                x={1020} y={230} width={160} height={68} shape="process"
                lines={["Lihat arus", "pra-gangguan"]} state="static"
                inputSide="left" outputSides={["right"]}
              />
              <FlowNode
                x={1230} y={230} width={190} height={96} shape="decision"
                lines={["Beban fasa", "≥80% pra-gangguan?"]} state={loading}
                inputSide="left" outputSides={["top", "bottom"]}
              />
              <FlowNode
                x={1480} y={115} width={155} height={48} shape="terminal"
                lines={["FLYING OBJECT"]} state={outcomes.flyingObject} outcome inputSide="left"
              />
              <FlowNode
                x={1480} y={315} width={175} height={48} shape="terminal"
                lines={["SAGGING", "KONDUKTOR"]} state={outcomes.saggingConductor} outcome inputSide="left"
              />
              <FlowNode
                x={850} y={450} width={180} height={112} shape="decision"
                lines={["IN 0,6–0,9 pu", "≥120 ms dan", "tegangan fasa", "0,6–0,9 pu?"]} state={groundRise}
                inputSide="top" outputSides={["bottom", "right"]}
              />
              <FlowNode
                x={850} y={640} width={135} height={48} shape="terminal"
                lines={["POHON"]} state={outcomes.tree} outcome inputSide="top"
              />
              <FlowNode
                x={1090} y={450} width={180} height={96} shape="decision"
                lines={["Unbalance arus dan", "tegangan fasa turun", "mendekati nol?"]} state={unbalanceAndVoltageDrop}
                inputSide="left" outputSides={["bottom", "right"]}
              />
              <FlowNode
                x={1090} y={640} width={185} height={48} shape="terminal"
                lines={["KONDUKTOR PUTUS"]} state={outcomes.brokenConductor} outcome inputSide="top"
              />
              <FlowNode
                x={1400} y={450} width={180} height={96} shape="decision"
                lines={["Gangguan 1 fasa tanah;", "harmonik arus 2/4/6", "≥3%, THD ≥20%?"]} state={harmonics}
                inputSide="left" outputSides={["bottom", "right"]}
              />
              <FlowNode
                x={1400} y={640} width={145} height={48} shape="terminal"
                lines={["HEWAN"]} state={outcomes.animal} outcome inputSide="top"
              />
              <FlowNode
                x={1615} y={450} width={110} height={48} shape="terminal"
                lines={["USF"]} state={outcomes.usf} outcome inputSide="left"
              />
            </g>
          </svg>
        </div>
      </div>

      <section className="panel analysis-flowchart-result" aria-label="Hasil analisis pada sampel terpilih">
        <span><strong>Pola listrik</strong>{analysis?.faultType ?? "Menunggu analisis..."}</span>
        <span><strong>Penyebab</strong>{causeText}</span>
        {analysis?.animalCriteriaMet === null && (
          <span className="flowchart-result-note">Data satu siklus belum cukup untuk menilai harmonik.</span>
        )}
      </section>
    </section>
  );
}
