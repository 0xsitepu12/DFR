import type { ChecklistMeasurementRow, LightningActivity } from "./checklist";
import type { AnalysisSummary, ChecklistMetrics } from "./types";
import "./AnalysisFlowchart.css";

type FlowState = "met" | "not-met" | "unknown";
type FlowElementState = FlowState | "static";
type BranchChoice = "yes" | "no";
type NodeShape = "terminal" | "process" | "decision";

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
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  shape: NodeShape;
  lines: string[];
  state: FlowElementState;
  outcome?: boolean;
}) {
  const left = x - width / 2;
  const top = y - height / 2;
  const label = statusLabel(state, outcome);
  const totalHeight = lines.length * 15 + (label ? 13 : 0);
  const firstLineY = y - totalHeight / 2 + 11;
  const points =
    shape === "decision"
      ? `${x},${top} ${x + width / 2},${y} ${x},${y + height / 2} ${left},${y}`
      : `${left + width * 0.12},${top} ${x + width / 2},${top} ${x + width / 2 - width * 0.12},${y + height / 2} ${left},${y + height / 2}`;

  return (
    <g
      className={`analysis-flow-node analysis-flow-node-${shape}`}
      data-state={state}
      data-outcome={outcome}
      aria-label={`${lines.join(" ")}: ${label || "Alur analisis DFR"}`}
    >
      <title>{`${lines.join(" ")}${label ? ` — ${label}` : ""}`}</title>
      {shape === "terminal" ? (
        <rect
          className="analysis-flow-node-shape"
          x={left}
          y={top}
          width={width}
          height={height}
          rx={height / 2}
        />
      ) : (
        <polygon className="analysis-flow-node-shape" points={points} />
      )}
      <text className="analysis-flow-node-text" textAnchor="middle">
        {lines.map((line, index) => (
          <tspan key={`${line}-${index}`} x={x} y={firstLineY + index * 15}>
            {line}
          </tspan>
        ))}
        {label && (
          <tspan
            className="analysis-flow-node-status"
            x={x}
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
    <section className="page-content analysis-flowchart-page">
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

      <div className="panel analysis-flowchart-panel">
        <div
          className="analysis-flowchart-scroll"
          tabIndex={0}
          aria-label="Flowchart analisis DFR, geser horizontal untuk melihat seluruh diagram"
        >
          <svg
            className="analysis-flowchart-svg"
            viewBox="0 0 1680 650"
            role="group"
            aria-labelledby="analysis-flowchart-title analysis-flowchart-description"
          >
            <title id="analysis-flowchart-title">Flowchart analisis gangguan DFR</title>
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
                  refX="7"
                  refY="4"
                  orient="auto"
                  markerUnits="strokeWidth"
                >
                  <path d="M0,0 L8,4 L0,8 Z" />
                </marker>
              ))}
            </defs>

            <FlowBranch d="M112 230 H156" state="static" />
            <FlowBranch d="M284 230 H340" state="static" />
            <FlowBranch d="M500 230 H532" state={changesYes} label="Y" labelX={516} labelY={218} />
            <FlowBranch d="M420 167 V109" state={branchState(change, "no")} label="T" labelX={434} labelY={153} />
            <FlowBranch
              d="M635 296 V370 H560 V396"
              state={lightningYes}
              label="Y"
              labelX={572}
              labelY={386}
            />
            <FlowBranch d="M738 230 H777" state={lightningNo} label="T" labelX={756} labelY={218} />
            <FlowBranch d="M850 289 V320 H780 V344" state={neutralYes} label="Y" labelX={866} labelY={321} />
            <FlowBranch d="M923 230 H950" state={neutralNo} label="T" labelX={936} labelY={218} />
            <FlowBranch d="M1090 230 H1135" state="static" />
            <FlowBranch d="M1325 230 H1370 V115 H1402" state={loadingNo} label="T" labelX={1348} labelY={218} />
            <FlowBranch d="M1230 296 V335" state={loadingYes} label="Y" labelX={1247} labelY={322} />
            <FlowBranch d="M780 496 V586" state={groundYes} label="Y" labelX={796} labelY={557} />
            <FlowBranch d="M925 420 H950" state={groundNo} label="T" labelX={938} labelY={408} />
            <FlowBranch d="M1090 496 V586" state={unbalanceYes} label="Y" labelX={1106} labelY={557} />
            <FlowBranch d="M1230 420 H1250" state={unbalanceNo} label="T" labelX={1240} labelY={408} />
            <FlowBranch d="M1400 496 V585" state={harmonicsYes} label="Y" labelX={1416} labelY={557} />
            <FlowBranch d="M1550 420 H1560" state={harmonicsNo} label="T" labelX={1555} labelY={408} />

            <FlowNode x={60} y={230} width={105} height={46} shape="terminal" lines={["GANGGUAN"]} state="static" />
            <FlowNode x={220} y={230} width={145} height={66} shape="process" lines={["Download DFR", "dan LDS"]} state="static" />
            <FlowNode x={420} y={230} width={160} height={126} shape="decision" lines={["Ada perubahan", "arus dan tegangan?"]} state={change} />
            <FlowNode x={420} y={85} width={125} height={46} shape="terminal" lines={["NSF"]} state={outcomes.nsf} outcome />
            <FlowNode x={635} y={230} width={205} height={132} shape="decision" lines={["Aktivitas petir,", "muncul IN dan", "ripple 3 fasa?"]} state={lightning} />
            <FlowNode x={560} y={420} width={110} height={48} shape="terminal" lines={["PETIR"]} state={outcomes.lightning} outcome />
            <FlowNode x={850} y={230} width={145} height={118} shape="decision" lines={["Terdapat IN?"]} state={neutral} />
            <FlowNode x={1020} y={230} width={160} height={68} shape="process" lines={["Lihat arus", "pra-gangguan"]} state="static" />
            <FlowNode x={1230} y={230} width={190} height={132} shape="decision" lines={["Beban fasa", "≥80% pra-gangguan?"]} state={loading} />
            <FlowNode x={1480} y={115} width={155} height={48} shape="terminal" lines={["FLYING OBJECT"]} state={outcomes.flyingObject} outcome />
            <FlowNode x={1230} y={360} width={175} height={48} shape="terminal" lines={["SAGGING", "KONDUKTOR"]} state={outcomes.saggingConductor} outcome />
            <FlowNode x={780} y={420} width={290} height={152} shape="decision" lines={["IN 0,6–0,9 pu ≥120 ms", "dan tegangan fasa", "0,6–0,9 pu?"]} state={groundRise} />
            <FlowNode x={780} y={610} width={135} height={48} shape="terminal" lines={["POHON"]} state={outcomes.tree} outcome />
            <FlowNode x={1090} y={420} width={280} height={152} shape="decision" lines={["Unbalance arus dan", "tegangan fasa turun", "mendekati nol?"]} state={unbalanceAndVoltageDrop} />
            <FlowNode x={1090} y={610} width={185} height={48} shape="terminal" lines={["KONDUKTOR PUTUS"]} state={outcomes.brokenConductor} outcome />
            <FlowNode x={1400} y={420} width={300} height={152} shape="decision" lines={["Gangguan 1 fasa tanah;", "harmonik arus 2/4/6", "≥3%, THD ≥20%?"]} state={harmonics} />
            <FlowNode x={1400} y={610} width={145} height={48} shape="terminal" lines={["HEWAN"]} state={outcomes.animal} outcome />
            <FlowNode x={1615} y={420} width={110} height={48} shape="terminal" lines={["USF"]} state={outcomes.usf} outcome />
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
