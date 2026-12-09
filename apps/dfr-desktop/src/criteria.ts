import { channelPrefix, formatNumber, formatQuantity } from "./formatters";
import type { ChecklistMetrics } from "./types";

/**
 * The criteria of the asset flowchart ("Alur analisa DFR"), evaluated from the measurements.
 * Every view (Grafik indicators, Analisis table, Alur analisis flowchart) reads these, so a
 * criterion is decided in exactly one place.
 */

/** Manual confirmation of lightning activity at the time of the fault. */
export type LightningActivity = "unset" | "yes" | "no";
/** "unknown" when the recording cannot decide the criterion. */
export type CriterionState = "yes" | "no" | "unknown";

/** "Kenaikan IN": IN fundamental at least this many times its pre-fault value… */
export const GROUND_RISE_FACTOR = 3;
/** …and at least this share of nominal current, so noise on a near-zero IN does not count. */
export const GROUND_RISE_FLOOR_RATIO = 0.05;
export const GROUND_IN_MIN_DURATION_MS = 120;
export const PHASE_VOLTAGE_RANGE_PU = [0.6, 0.9] as const;
/** "Mendekati nol": phase current vs its pre-fault value. */
export const NEAR_ZERO_RATIO = 0.1;
export const UNBALANCE_THRESHOLD_PERCENT = 10;
export const LOADING_THRESHOLD_PERCENT = 80;
export const HARMONIC_ORDER_THRESHOLD_PERCENT = 3;
export const THD_THRESHOLD_PERCENT = 20;

export interface CriteriaSettings {
  changeThresholdPercent: number;
  rippleThresholdPercent: number;
  nominalCurrentAmps: number;
  groundThresholdAmps: number;
  sampleRateHz: number;
  lineFrequencyHz: number;
  /** Cycles before the trigger are the pre-fault reference of the IN rise check. */
  triggerSampleIndex: number;
  lightningActivity: LightningActivity;
  /** Backend harmonic check on the faulted phase over the markers; null when it cannot be judged. */
  animalCriteriaMet: boolean | null;
}

export interface Criterion {
  label: string;
  /** What was measured, ready to display. */
  measured: string;
  /** The condition it is compared with, ready to display. */
  requirement: string;
  state: CriterionState;
}

export interface GroundRiseDuration {
  /**
   * Longest run of consecutive cycles, anywhere in the recording, with IN at or above
   * thresholdAmps while all three phase currents still flow, in ms.
   */
  durationMs: number;
  /** Where that longest run lies, in whole cycles from the start of the recording. */
  run: { startCycle: number; cycleCount: number } | null;
  /** Per cycle: a phase current had fallen near zero (a pole open), so the cycle is not counted. */
  poleOpenByCycle: boolean[];
  /** IN before the fault: median per-cycle IN over the cycles before the trigger. */
  baselineAmps: number;
  /** IN fundamental RMS that counts as risen: GROUND_RISE_FACTOR × pre-fault, at least GROUND_RISE_FLOOR_RATIO × In. */
  thresholdAmps: number;
  hasData: boolean;
}

export interface Criteria {
  change: Criterion & { changedChannels: number };
  neutral: Criterion & { peakAmps: number | null };
  lightning: Criterion;
  ripple: Criterion;
  groundDuration: Criterion & { duration: GroundRiseDuration | null };
  phaseVoltageSag: Criterion;
  /** POHON: IN risen above its pre-fault value long enough, and a phase voltage at 0,6–0,9 pu. */
  groundRise: Criterion;
  unbalance: Criterion & { maximumUnbalancePercent: number | null; lowCurrentPhases: string[] };
  /** KONDUKTOR PUTUS: unbalance with a near-zero phase current. */
  brokenConductor: Criterion;
  harmonics: Criterion;
  loading: Criterion & { loadPercentByPhase: number[] };
}

function stateOf(value: boolean | null): CriterionState {
  if (value === null) return "unknown";
  return value ? "yes" : "no";
}

/** Both conditions required: a "no" decides, otherwise any "unknown" leaves it open. */
function bothStates(first: CriterionState, second: CriterionState): CriterionState {
  if (first === "no" || second === "no") return "no";
  if (first === "unknown" || second === "unknown") return "unknown";
  return "yes";
}

function maximumOf(values: (number | null)[]) {
  const present = values.filter((value): value is number => value !== null);
  return present.length > 0 ? Math.max(...present) : null;
}

export function median(values: (number | null)[]) {
  const present = values.filter((value): value is number => value !== null).sort((a, b) => a - b);
  if (present.length === 0) return null;
  const middle = Math.floor(present.length / 2);
  return present.length % 2 === 1 ? present[middle] : (present[middle - 1] + present[middle]) / 2;
}

export function nearZeroPhaseCurrentThreshold(baselineFundamentalAmps: number | null) {
  return baselineFundamentalAmps !== null && baselineFundamentalAmps > Number.EPSILON
    ? baselineFundamentalAmps * NEAR_ZERO_RATIO
    : null;
}

function cycleDurationMs(sampleRateHz: number, lineFrequencyHz: number) {
  return (Math.round(sampleRateHz / lineFrequencyHz) / sampleRateHz) * 1000;
}

/** The longest stretch of consecutive values that match, as its first index and length. */
function longestRun(values: (number | null)[], matches: (value: number) => boolean) {
  let best: { startCycle: number; cycleCount: number } | null = null;
  let start = 0;
  let length = 0;
  for (const [index, value] of values.entries()) {
    if (value === null || !matches(value)) {
      length = 0;
      continue;
    }
    if (length === 0) start = index;
    length += 1;
    if (!best || length > best.cycleCount) best = { startCycle: start, cycleCount: length };
  }
  return best;
}

/**
 * "Ada kenaikan IN pada durasi ≥120 ms": the longest stretch of whole cycles in which IN stays
 * risen above its pre-fault value. Scans the whole recording, not just the duration markers
 * (which default to ±50 ms around the trigger: shorter than the 120 ms needed).
 *
 * The pre-fault values come from the cycles before the trigger, so moving the markers does not
 * change them. Counting stops once a phase current falls near zero: after a pole opens, IN
 * comes from the open-pole unbalance, not from the fault.
 */
export function groundRiseDuration(
  metrics: ChecklistMetrics,
  settings: Pick<CriteriaSettings, "nominalCurrentAmps" | "sampleRateHz" | "lineFrequencyHz" | "triggerSampleIndex">,
): GroundRiseDuration {
  const samplesPerCycle = Math.round(settings.sampleRateHz / settings.lineFrequencyHz);
  const preTriggerCycles = samplesPerCycle > 0
    ? Math.floor(settings.triggerSampleIndex / samplesPerCycle)
    : 0;
  const beforeTrigger = (values: (number | null)[]) => median(values.slice(0, preTriggerCycles));

  const rmsByCycle = metrics.groundFundamentalRmsByCycleFullRecord;
  const baselineAmps = beforeTrigger(rmsByCycle) ?? metrics.ground.baselineRms;
  const thresholdAmps = Math.max(
    GROUND_RISE_FACTOR * baselineAmps,
    GROUND_RISE_FLOOR_RATIO * settings.nominalCurrentAmps,
  );

  const phases = metrics.currentFundamentalRmsByCycleFullRecord;
  const phaseBaselines = phases.map(beforeTrigger);
  const poleOpenByCycle = rmsByCycle.map((_, cycle) =>
    phases.some((series, index) => {
      const baseline = phaseBaselines[index];
      if (baseline === null || baseline <= Number.EPSILON) return false;
      const value = series[cycle];
      return value === null || value < NEAR_ZERO_RATIO * baseline;
    }),
  );
  const run = longestRun(
    rmsByCycle.map((rms, cycle) => (poleOpenByCycle[cycle] ? null : rms)),
    (rms) => rms >= thresholdAmps,
  );

  return {
    durationMs: (run?.cycleCount ?? 0) * cycleDurationMs(settings.sampleRateHz, settings.lineFrequencyHz),
    run,
    poleOpenByCycle,
    baselineAmps,
    thresholdAmps,
    hasData: Number.isFinite(baselineAmps) && maximumOf(rmsByCycle) !== null,
  };
}

/** Phase voltage during the event as a share of its pre-fault value; null without a baseline. */
export function voltagePerUnit(channel: ChecklistMetrics["voltage"][number]) {
  return channel.baselineRms > Number.EPSILON ? channel.eventRms / channel.baselineRms : null;
}

/** The most rippled cycle in which all three phases were measured, judged by its weakest phase. */
function strongestSimultaneousRipple(metrics: ChecklistMetrics) {
  const cycleCount = metrics.voltage.length > 0
    ? Math.min(...metrics.voltage.map((channel) => channel.ripplePercentByCycle.length))
    : 0;
  let strongest: number | null = null;
  for (let cycle = 0; cycle < cycleCount; cycle += 1) {
    const values = metrics.voltage.map((channel) => channel.ripplePercentByCycle[cycle]);
    if (!values.every((value): value is number => value !== null)) continue;
    strongest = Math.max(strongest ?? -Infinity, Math.min(...values));
  }
  return strongest;
}

interface BrokenConductorCycleEvidence {
  unbalancePercent: number;
  currentRmsByPhase: number[];
  baselineRmsByPhase: number[];
}

export function brokenConductorCycleEvidence(
  metrics: ChecklistMetrics,
  settings: Pick<CriteriaSettings, "sampleRateHz" | "lineFrequencyHz" | "triggerSampleIndex">,
): BrokenConductorCycleEvidence[] {
  const samplesPerCycle = Math.round(settings.sampleRateHz / settings.lineFrequencyHz);
  const phases = metrics.currentFundamentalRmsByCycleFullRecord;
  if (
    samplesPerCycle <= 0 ||
    phases.length === 0 ||
    phases.length !== metrics.current.length
  ) return [];

  const cycleCount = Math.min(...phases.map((series) => series.length));
  const preTriggerCycles = Math.floor(settings.triggerSampleIndex / samplesPerCycle);
  if (preTriggerCycles === 0 || preTriggerCycles >= cycleCount) return [];

  const baselineRmsByPhase: number[] = [];
  for (const series of phases) {
    const baseline = median(series.slice(0, preTriggerCycles));
    if (baseline === null || baseline <= Number.EPSILON) return [];
    baselineRmsByPhase.push(baseline);
  }

  const evidence: BrokenConductorCycleEvidence[] = [];
  for (let cycle = preTriggerCycles; cycle < cycleCount; cycle += 1) {
    // A null fundamental means no measurable AC current, as with an open phase.
    const currentRmsByPhase = phases.map((series) => series[cycle] ?? 0);
    if (!currentRmsByPhase.every(Number.isFinite)) continue;
    const average =
      currentRmsByPhase.reduce((sum, value) => sum + value, 0) / currentRmsByPhase.length;
    if (average <= Number.EPSILON) continue;

    evidence.push({
      unbalancePercent:
        (Math.max(...currentRmsByPhase.map((value) => Math.abs(value - average))) / average) * 100,
      currentRmsByPhase,
      baselineRmsByPhase,
    });
  }
  return evidence;
}

/** Per post-trigger cycle: unbalance and a phase current near zero vs its pre-trigger level. */
function currentUnbalance(metrics: ChecklistMetrics, settings: CriteriaSettings) {
  const cycles = brokenConductorCycleEvidence(metrics, settings);
  let hasData = false;
  let maximumUnbalancePercent = 0;
  let detected = false;
  let lowCurrentPhases: string[] = [];

  for (const cycle of cycles) {
    hasData = true;
    maximumUnbalancePercent = Math.max(maximumUnbalancePercent, cycle.unbalancePercent);
    const lowPhases = cycle.currentRmsByPhase
      .flatMap((value, index) => {
        const threshold = nearZeroPhaseCurrentThreshold(cycle.baselineRmsByPhase[index]);
        return threshold !== null && value <= threshold ? [metrics.current[index].name] : [];
      });
    if (cycle.unbalancePercent >= UNBALANCE_THRESHOLD_PERCENT && lowPhases.length > 0) {
      detected = true;
      if (lowCurrentPhases.length === 0) lowCurrentPhases = lowPhases;
    }
  }

  return { hasData, detected, maximumUnbalancePercent, lowCurrentPhases };
}

function phaseList(metrics: ChecklistMetrics, values: (number | null)[], digits: number, suffix = "") {
  return metrics.voltage
    .map((channel, index) => `${channelPrefix(channel.name).slice(1)} ${formatNumber(values[index], digits)}${suffix}`)
    .join(" · ");
}

/** Labels and conditions, independent of whether measurements have arrived. */
function describeCriteria(settings: CriteriaSettings) {
  const nearZeroPercent = NEAR_ZERO_RATIO * 100;
  return {
    change: ["Perubahan arus/tegangan", `|ΔRMS| ≥ ${formatNumber(settings.changeThresholdPercent, 1)}% pada salah satu kanal`],
    neutral: ["Arus netral IN", `Puncak IN ≥ ${formatQuantity(settings.groundThresholdAmps, "A", 0)}`],
    ripple: ["Ripple tiga fasa serentak", `Ketiga fasa ≥ ${formatNumber(settings.rippleThresholdPercent, 1)}% pada siklus yang sama`],
    groundDuration: ["Durasi kenaikan IN", `IN ≥ ${GROUND_RISE_FACTOR}× pra-trigger (min. ${GROUND_RISE_FLOOR_RATIO * 100}% In) selama ≥ ${GROUND_IN_MIN_DURATION_MS} ms saat ketiga arus fasa masih mengalir`],
    phaseVoltageSag: ["Tegangan fasa 0,6–0,9 pu", "Salah satu fasa 0,6–0,9 pu"],
    groundRise: ["Kenaikan IN dan tegangan 0,6–0,9 pu", `IN naik ≥ ${GROUND_IN_MIN_DURATION_MS} ms dan tegangan fasa 0,6–0,9 pu`],
    unbalance: ["Ketidakseimbangan arus", `≥ ${UNBALANCE_THRESHOLD_PERCENT}%`],
    brokenConductor: ["Unbalance arus dan arus fasa turun mendekati nol", `Ketidakseimbangan ≥ ${UNBALANCE_THRESHOLD_PERCENT}% dan arus fasa yang sama ≤ ${nearZeroPercent}% RMS pra-trigger`],
    loading: ["Beban pra-gangguan", `Salah satu fasa ≥ ${LOADING_THRESHOLD_PERCENT}% In`],
  } satisfies Record<string, [string, string]>;
}

export function evaluateCriteria(
  metrics: ChecklistMetrics | null,
  settings: CriteriaSettings,
): Criteria {
  const text = describeCriteria(settings);
  const describe = (key: keyof typeof text, measured: string, state: CriterionState): Criterion => ({
    label: text[key][0],
    requirement: text[key][1],
    measured,
    state,
  });
  const lightning: Criterion = {
    label: "Aktivitas petir",
    measured:
      settings.lightningActivity === "yes"
        ? "Ya"
        : settings.lightningActivity === "no"
          ? "Tidak"
          : "Belum diisi",
    requirement: "Input manual operator",
    state: stateOf(
      settings.lightningActivity === "unset" ? null : settings.lightningActivity === "yes",
    ),
  };
  const harmonics: Criterion = {
    label: "Harmonisa orde 2/4/6 dan THD",
    measured:
      settings.animalCriteriaMet === null
        ? "Belum dapat dinilai"
        : settings.animalCriteriaMet
          ? "Terpenuhi pada fasa terganggu"
          : "Tidak terpenuhi",
    requirement: `Gangguan 1 fasa-tanah; arus fasa terganggu pada rentang penanda: H2/H4/H6 ≥ ${HARMONIC_ORDER_THRESHOLD_PERCENT}% dan THD ≥ ${THD_THRESHOLD_PERCENT}%`,
    state: stateOf(settings.animalCriteriaMet),
  };

  if (!metrics) {
    const pending = (key: keyof typeof text) => describe(key, "Menunggu pengukuran", "unknown");
    return {
      change: { ...pending("change"), changedChannels: 0 },
      neutral: { ...pending("neutral"), peakAmps: null },
      lightning,
      ripple: pending("ripple"),
      groundDuration: { ...pending("groundDuration"), duration: null },
      phaseVoltageSag: pending("phaseVoltageSag"),
      groundRise: pending("groundRise"),
      unbalance: { ...pending("unbalance"), maximumUnbalancePercent: null, lowCurrentPhases: [] },
      brokenConductor: pending("brokenConductor"),
      harmonics,
      loading: { ...pending("loading"), loadPercentByPhase: [] },
    };
  }

  const signalChannels = [...metrics.voltage, ...metrics.current];
  const changedChannels = signalChannels.filter(
    (channel) =>
      channel.changePercent !== null &&
      Math.abs(channel.changePercent) >= settings.changeThresholdPercent,
  ).length;
  const incompleteChange = signalChannels.some((channel) => channel.changePercent === null);

  const peakAmps = maximumOf(metrics.groundFundamentalMagnitudeByCycle);

  const strongestRipple = strongestSimultaneousRipple(metrics);

  const duration = groundRiseDuration(metrics, settings);
  const voltagesPu = metrics.voltage.map(voltagePerUnit);
  const comparableVoltages = voltagesPu.filter((value): value is number => value !== null);
  const sagDetected = comparableVoltages.some(
    (perUnit) => perUnit >= PHASE_VOLTAGE_RANGE_PU[0] && perUnit <= PHASE_VOLTAGE_RANGE_PU[1],
  );
  const phaseVoltageSag = describe(
    "phaseVoltageSag",
    phaseList(metrics, voltagesPu, 2, " pu"),
    sagDetected
      ? "yes"
      : comparableVoltages.length === metrics.voltage.length && comparableVoltages.length > 0
        ? "no"
        : "unknown",
  );
  const groundDuration = {
    ...describe(
      "groundDuration",
      duration.hasData
        ? `${formatNumber(duration.durationMs, 0)} ms (IN pra ${formatQuantity(duration.baselineAmps, "A", 1)}, ambang ${formatQuantity(duration.thresholdAmps, "A", 1)})`
        : "—",
      stateOf(duration.hasData ? duration.durationMs >= GROUND_IN_MIN_DURATION_MS : null),
    ),
    duration,
  };

  const unbalance = currentUnbalance(metrics, settings);
  const unbalanceCriterion = {
    ...describe(
      "unbalance",
      unbalance.hasData
        ? `${formatNumber(unbalance.maximumUnbalancePercent, 1)}% · ${
          unbalance.lowCurrentPhases.length > 0
            ? `${unbalance.lowCurrentPhases.map(channelPrefix).join(", ")} ≈ 0`
            : "tidak ada fasa ≈ 0"
        }`
        : "—",
      stateOf(unbalance.hasData ? unbalance.detected : null),
    ),
    maximumUnbalancePercent: unbalance.hasData ? unbalance.maximumUnbalancePercent : null,
    lowCurrentPhases: unbalance.lowCurrentPhases,
  };
  const loadPercentByPhase = metrics.current.map(
    (channel) => (channel.baselineRms / settings.nominalCurrentAmps) * 100,
  );

  return {
    change: {
      ...describe(
        "change",
        `${changedChannels} dari ${signalChannels.length} kanal`,
        changedChannels > 0 ? "yes" : incompleteChange ? "unknown" : "no",
      ),
      changedChannels,
    },
    neutral: {
      ...describe(
        "neutral",
        `puncak ${formatQuantity(peakAmps, metrics.ground.unit)}`,
        stateOf(peakAmps === null ? null : peakAmps >= settings.groundThresholdAmps),
      ),
      peakAmps,
    },
    lightning,
    ripple: describe(
      "ripple",
      phaseList(metrics, metrics.voltage.map((channel) => channel.ripplePercent), 1, "%"),
      strongestRipple === null
        ? "unknown"
        : strongestRipple >= settings.rippleThresholdPercent
          ? "yes"
          : "no",
    ),
    groundDuration,
    phaseVoltageSag,
    groundRise: describe(
      "groundRise",
      `${groundDuration.measured}; ${phaseVoltageSag.measured}`,
      bothStates(groundDuration.state, phaseVoltageSag.state),
    ),
    unbalance: unbalanceCriterion,
    brokenConductor: describe(
      "brokenConductor",
      unbalanceCriterion.measured,
      unbalanceCriterion.state,
    ),
    harmonics,
    loading: {
      ...describe(
        "loading",
        phaseList(metrics, loadPercentByPhase, 0, "%"),
        stateOf(
          loadPercentByPhase.length === 0
            ? null
            : Math.max(...loadPercentByPhase) >= LOADING_THRESHOLD_PERCENT,
        ),
      ),
      loadPercentByPhase,
    },
  };
}
