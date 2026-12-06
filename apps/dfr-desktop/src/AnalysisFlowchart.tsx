import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChecklistMeasurementRow, LightningActivity } from "./checklist";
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
  extraOutputPorts = [],
  parameters = [],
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
  extraOutputPorts?: { side: NodeSide; offset: number }[];
  parameters?: string[];
}) {
  const left = x - width / 2;
  const top = y - height / 2;
  const label = statusLabel(state, outcome);
  const totalHeight = lines.length * 15 + (label ? 13 : 0);
  const firstLineY = y - totalHeight / 2 + 11;
  const textX = left + 14;
  const parameterX = left + 5;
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
      aria-label={`${lines.join(" ")}: ${label || "Alur analisis DFR"}${parameters.length ? `; ${parameters.join("; ")}` : ""}`}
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
      {parameters.length > 0 && (
        <text className="analysis-flow-node-parameters" textAnchor="start">
          {parameters.map((parameter, index) => (
            <tspan
              key={`${parameter}-${index}`}
              x={parameterX}
              y={top + height + 12 + index * 10}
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
  const lightning = allMet([
    rowState(measurementRows, "lightning"),
    rowState(measurementRows, "ripple-three-phase"),
  ]);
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
    `${channel.name.replace(/^V/, "").trim().split(/\s+/)[0]} ${formatParameterNumber(channel.ripplePercent, 0)}%`,
  ) ?? [];
  const maximumLoadPercent =
    metrics && metrics.current.length > 0 && nominalCurrentAmps > Number.EPSILON
      ? Math.max(...metrics.current.map((channel) => channel.baselineRms / nominalCurrentAmps * 100))
      : null;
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
    return `${channel.name.replace(/^V/, "")} ${formatParameterNumber(ratio, 0)}%`;
  }).join(" ") ?? "—";
  const loadingPhaseParameters = metrics && nominalCurrentAmps > Number.EPSILON
    ? metrics.current.map((channel) =>
      `${channel.name.replace(/^I/, "")} ${formatParameterNumber(channel.baselineRms / nominalCurrentAmps * 100, 0)}%`,
    )
    : [];
  const lightningActivityLabel =
    lightningActivity === "yes" ? "Ya" : lightningActivity === "no" ? "Tidak" : "Belum";
  const changeParameters = changeMatch
    ? [`${changeMatch[1]} fasa · ambang ${changeMatch[2]}`]
    : ["Menunggu data"];
  const rippleParameterLines = ripplePhaseParameters.length > 0
    ? [
      `Ripple ${ripplePhaseParameters[0]}`,
      ripplePhaseParameters.slice(1).join(" "),
      `Ambang ≥${rippleThresholdPercent}%`,
    ]
    : ["Ripple: —", `Ambang ≥${rippleThresholdPercent}%`];
  const lightningParameters = [
    `Petir: ${lightningActivityLabel}`,
    ...rippleParameterLines,
  ];
  const neutralParameters = [
    `IN max ${formatParameterNumber(maximumGroundMagnitude)} A`,
    `Ambang ${formatParameterNumber(groundThresholdAmps)} A`,
  ];
  const loadingParameters = loadingPhaseParameters.length > 0
    ? [
      `Fasa ${loadingPhaseParameters.slice(0, 2).join(" ")}`,
      `${loadingPhaseParameters.slice(2).join(" ")} · maks ${formatParameterNumber(maximumLoadPercent)}%`,
      "Ambang 80%",
    ]
    : ["Fasa: —", "Maks: —", "Ambang 80%"];
  const groundParameters = [
    `IN max ${formatParameterNumber(maximumGroundPu, 2)} pu (rekaman)`,
    `Durasi ${groundDurationMatch?.[1] ?? "—"}ms / ≥${groundDurationMatch?.[2] ?? "120"}ms`,
  ];
  const unbalanceParameters = [
    `Unbal ${unbalanceParts[0] ?? "—"}`,
    `I≤10%: ${unbalancePhaseMatch?.[1] ?? "—"}`,
    `V% ${voltageRatioSummary}`,
  ];
  const harmonicParameters = harmonicSpectrum
    ? [
      `H2/H4 maks ${formatParameterNumber(maximumHarmonicPercent(harmonicSpectrum, 2), 1)}/${formatParameterNumber(maximumHarmonicPercent(harmonicSpectrum, 4), 1)}%`,
      `H6/THD maks ${formatParameterNumber(maximumHarmonicPercent(harmonicSpectrum, 6), 1)}/${formatParameterNumber(maximumThdPercent(harmonicSpectrum), 1)}%`,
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
  const groundReach = allMet([lightningReach, lightningNo]);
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
    lightning: allMet([lightningReach, lightningYes]),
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
  const causeText = analysis?.cause ?? "Menunggu hasil analisis";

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
            viewBox="0 0 1420 680"
            role="group"
            aria-label="Flowchart analisis gangguan DFR"
            aria-describedby="analysis-flowchart-description"
          >
            <desc id="analysis-flowchart-description">
              Diagram bercabang untuk mengenali NSF, petir, pohon, konduktor putus, hewan,
              USF, sagging konduktor, dan flying object. Warna mengikuti hasil pengukuran.
            </desc>
            <FlowBranch d="M10 200 H55" state="static" />
            <g transform="translate(-280 0)">
              <FlowBranch d="M505 200 H578" state={changesYes} />
              <FlowBranch d="M420 157 V108" state={branchState(change, "no")} label="T" labelX={434} labelY={135} />
              <FlowBranch
                d="M650 506 V616"
                state={lightningYesState}
                label="Y"
                labelX={665}
                labelY={561}
              />
              <FlowBranch d="M650 241 V394" state={neutralYesState} label="Y" labelX={665} labelY={315} />
              <FlowBranch
                d="M723 220 H870 V394"
                state={stateAlongPath(groundReach, "met")}
                label="Y"
                labelX={750}
                labelY={208}
              />
              <FlowBranch
                d="M723 180 H990"
                state={stateAlongPath(loadingReach, "met")}
                label="T"
                labelX={750}
                labelY={168}
              />
              <FlowBranch d="M1150 180 H1195" state={stateAlongPath(loadingReach, "met")} />
              <FlowBranch d="M1290 132 V95 H1453" state={loadingNoState} label="T" labelX={1307} labelY={125} />
              <FlowBranch d="M1290 228 V265 H1453" state={loadingYesState} label="Y" labelX={1415} labelY={255} />
              <FlowBranch d="M870 506 V616" state={groundYesState} label="Y" labelX={886} labelY={557} />
              <FlowBranch d="M960 450 H1000" state={groundNoState} label="T" labelX={980} labelY={438} />
              <FlowBranch d="M1090 506 V616" state={unbalanceYesState} label="Y" labelX={1106} labelY={561} />
              <FlowBranch d="M1180 450 H1220" state={unbalanceNoState} label="T" labelX={1200} labelY={438} />
              <FlowBranch d="M1310 506 V616" state={harmonicsYesState} label="Y" labelX={1326} labelY={561} />
              <FlowBranch d="M1400 450 H1560" state={harmonicsNoState} label="T" labelX={1480} labelY={438} />

              <FlowNode
                x={420} y={200} width={170} height={86} shape="decision"
                lines={["Ada perubahan", "arus dan tegangan?"]} state={change}
                inputSide="left" outputSides={["top", "right"]}
                parameters={changeParameters}
              />
              <FlowNode
                x={420} y={85} width={125} height={46} shape="terminal"
                lines={["NSF"]} state={outcomes.nsf} outcome inputSide="bottom"
              />
              <FlowNode
                x={650} y={200} width={145} height={82} shape="decision"
                lines={["Terdapat IN?"]} state={neutralNodeState}
                inputSide="left" outputSides={["bottom"]}
                extraOutputPorts={[
                  { side: "right", offset: -20 },
                  { side: "right", offset: 20 },
                ]}
                parameters={neutralParameters}
              />
              <FlowNode
                x={650} y={450} width={180} height={112} shape="decision"
                lines={["Aktivitas petir dan", "ripple 3 fasa?"]} state={lightningNodeState}
                inputSide="top" outputSides={["bottom"]}
                parameters={lightningParameters}
              />
              <FlowNode
                x={650} y={640} width={110} height={48} shape="terminal"
                lines={["PETIR"]} state={outcomes.lightning} outcome inputSide="top"
              />
              <FlowNode
                x={1070} y={180} width={160} height={68} shape="process"
                lines={["Lihat arus", "pra-gangguan"]} state="static"
                inputSide="left" outputSides={["right"]}
              />
              <FlowNode
                x={1290} y={180} width={190} height={96} shape="decision"
                lines={["Beban fasa", "≥80% pra-gangguan?"]} state={loadingNodeState}
                inputSide="left" outputSides={["top", "bottom"]}
                parameters={loadingParameters}
              />
              <FlowNode
                x={1540} y={95} width={175} height={48} shape="terminal"
                lines={["FLYING OBJECT"]} state={outcomes.flyingObject} outcome inputSide="left"
              />
              <FlowNode
                x={1540} y={265} width={175} height={48} shape="terminal"
                lines={["SAGGING", "KONDUKTOR"]} state={outcomes.saggingConductor} outcome inputSide="left"
              />
              <FlowNode
                x={870} y={450} width={180} height={112} shape="decision"
                lines={["IN 0,6–0,9 pu", "≥120 ms dan", "tegangan fasa", "0,6–0,9 pu?"]} state={groundNodeState}
                inputSide="top" outputSides={["bottom", "right"]}
                parameters={groundParameters}
              />
              <FlowNode
                x={870} y={640} width={135} height={48} shape="terminal"
                lines={["POHON"]} state={outcomes.tree} outcome inputSide="top"
              />
              <FlowNode
                x={1090} y={450} width={180} height={112} shape="decision"
                lines={["Unbalance arus dan", "tegangan fasa turun", "mendekati nol?"]} state={unbalanceNodeState}
                inputSide="left" outputSides={["bottom", "right"]}
                parameters={unbalanceParameters}
              />
              <FlowNode
                x={1090} y={640} width={185} height={48} shape="terminal"
                lines={["KONDUKTOR PUTUS"]} state={outcomes.brokenConductor} outcome inputSide="top"
              />
              <FlowNode
                x={1310} y={450} width={180} height={112} shape="decision"
                lines={["Gangguan 1 fasa tanah;", "harmonik arus 2/4/6", "≥3%, THD ≥20%?"]} state={harmonicsNodeState}
                inputSide="left" outputSides={["bottom", "right"]}
                parameters={harmonicParameters}
              />
              <FlowNode
                x={1310} y={640} width={145} height={48} shape="terminal"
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
