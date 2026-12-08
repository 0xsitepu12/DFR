import {
  GROUND_IN_MIN_DURATION_MS,
  groundRiseDuration,
  LOADING_THRESHOLD_PERCENT,
  NEAR_ZERO_RATIO,
  PHASE_VOLTAGE_RANGE_PU,
  UNBALANCE_THRESHOLD_PERCENT,
  voltagePerUnit,
  type LightningActivity,
} from "./criteria";
import { CAUSE_LABELS, type CauseKey, type DecisionKey } from "./faultTree";
import type { ChecklistMetrics } from "./types";

/**
 * Cause percentages from a "soft" version of the flowchart.
 *
 * Every decision box gets a chance of "Ya" (0–1) from how far its measured value is past
 * its threshold: exactly at the threshold is 50%, clearly past it approaches 100%, clearly
 * short of it approaches 0%. A cause's percentage is the product of the chances along its
 * path, so the causes always add up to 100% and, with clear-cut measurements, the largest one
 * is the flowchart's own result. These are rule-based confidence scores, not statistics.
 */

export interface CauseLikelihood {
  /** Chance of "Ya" per decision box; null when it could not be measured (counted as 50%). */
  decisions: Record<DecisionKey, number | null>;
  /** Percent per cause, 0–100; they add up to 100. */
  percent: Record<CauseKey, number>;
  /** Causes from most to least likely. */
  ranked: { key: CauseKey; label: string; percent: number }[];
}

interface CauseLikelihoodInput {
  metrics: ChecklistMetrics | null;
  /** Backend harmonic (animal) check on the faulted phase over the markers; null when it cannot be judged. */
  animalCriteriaMet: boolean | null;
  lightningActivity: LightningActivity;
  changeThresholdPercent: number;
  rippleThresholdPercent: number;
  nominalCurrentAmps: number;
  groundThresholdAmps: number;
  sampleRateHz: number;
  lineFrequencyHz: number;
  triggerSampleIndex: number;
}

/** About 75% at 1.2× the threshold, 92% at 1.5×; 21% at 0.8×, 2% at 0.5×. */
const RATIO_STEEPNESS = 6;
/** 95% in the middle of a band, 50% on its edges, 5% half a band-width outside it. */
const BAND_STEEPNESS = Math.log(19);
/** Manual lightning confirmation: "Belum diisi" counts as unconfirmed, as in the flowchart. */
const LIGHTNING_CHANCE: Record<LightningActivity, number> = { yes: 0.9, no: 0.05, unset: 0.1 };
/** The animal (harmonic) check only gives a yes/no from the backend. */
const HARMONIC_CHANCE = { met: 0.85, notMet: 0.15 };

function aboveThreshold(value: number, threshold: number) {
  if (!(threshold > 0)) return value > 0 ? 1 : 0;
  if (!(value > 0)) return 0;
  return 1 / (1 + (threshold / value) ** RATIO_STEEPNESS);
}

function belowThreshold(value: number, threshold: number) {
  if (!(value > 0)) return 1;
  return aboveThreshold(threshold, value);
}

function insideBand(value: number, low: number, high: number) {
  const halfWidth = (high - low) / 2;
  const distance = Math.min(value - low, high - value) / halfWidth;
  return 1 / (1 + Math.exp(-BAND_STEEPNESS * distance));
}

function maximum(values: number[]) {
  return values.length > 0 ? Math.max(...values) : null;
}

/** Both conditions are required (an AND box): unmeasured parts count as 50%. */
function both(first: number | null, second: number | null) {
  if (first === null && second === null) return null;
  return (first ?? 0.5) * (second ?? 0.5);
}

function decisionChances({
  metrics,
  animalCriteriaMet,
  lightningActivity,
  changeThresholdPercent,
  rippleThresholdPercent,
  nominalCurrentAmps,
  groundThresholdAmps,
  sampleRateHz,
  lineFrequencyHz,
  triggerSampleIndex,
}: CauseLikelihoodInput): Record<DecisionKey, number | null> {
  const harmonics =
    animalCriteriaMet === true
      ? HARMONIC_CHANCE.met
      : animalCriteriaMet === false
        ? HARMONIC_CHANCE.notMet
        : null;
  const lightning = LIGHTNING_CHANCE[lightningActivity];

  if (!metrics) {
    return {
      change: null,
      neutral: null,
      lightning,
      ripple: null,
      groundRise: null,
      brokenConductor: null,
      harmonics,
      loading: null,
    };
  }

  const largestChange = maximum(
    [...metrics.voltage, ...metrics.current]
      .map((channel) => channel.changePercent)
      .filter((value): value is number => value !== null)
      .map(Math.abs),
  );
  const change =
    largestChange === null ? null : aboveThreshold(largestChange, changeThresholdPercent);

  const largestGroundPeak = maximum(
    metrics.groundFundamentalMagnitudeByCycle.filter((value): value is number => value !== null),
  );
  const neutral =
    largestGroundPeak === null ? null : aboveThreshold(largestGroundPeak, groundThresholdAmps);

  // All three phases must ripple in the same cycle: the weakest phase decides each cycle.
  const rippleCycleCount =
    metrics.voltage.length > 0
      ? Math.min(...metrics.voltage.map((channel) => channel.ripplePercentByCycle.length))
      : 0;
  const weakestPhaseRipple: number[] = [];
  for (let cycle = 0; cycle < rippleCycleCount; cycle += 1) {
    const values = metrics.voltage.map((channel) => channel.ripplePercentByCycle[cycle]);
    if (values.every((value): value is number => value !== null)) {
      weakestPhaseRipple.push(Math.min(...values));
    }
  }
  const bestRipple = maximum(weakestPhaseRipple);
  const ripple = bestRipple === null ? null : aboveThreshold(bestRipple, rippleThresholdPercent);

  // POHON: IN risen above its pre-fault value long enough, and a phase voltage inside 0,6–0,9 pu.
  const groundDuration = groundRiseDuration(metrics, {
    nominalCurrentAmps,
    sampleRateHz,
    lineFrequencyHz,
    triggerSampleIndex,
  });
  const durationChance = groundDuration.hasData
    ? aboveThreshold(groundDuration.durationMs, GROUND_IN_MIN_DURATION_MS)
    : null;
  const voltageBandChance = maximum(
    metrics.voltage
      .map(voltagePerUnit)
      .filter((perUnit): perUnit is number => perUnit !== null)
      .map((perUnit) => insideBand(perUnit, ...PHASE_VOLTAGE_RANGE_PU)),
  );
  const groundRise = both(durationChance, voltageBandChance);

  // KONDUKTOR PUTUS: unbalance with a phase current near zero in the same cycle, and that
  // phase's voltage dropping near zero.
  const lowCurrentAmps = nominalCurrentAmps * NEAR_ZERO_RATIO;
  const currentCycleCount =
    metrics.current.length > 0
      ? Math.min(...metrics.current.map((channel) => channel.fundamentalRmsByCycle.length))
      : 0;
  const brokenCycleChances: number[] = [];
  for (let cycle = 0; cycle < currentCycleCount; cycle += 1) {
    const values = metrics.current.map((channel) => channel.fundamentalRmsByCycle[cycle]);
    if (!values.every((value): value is number => value !== null)) continue;
    const average = values.reduce((sum, value) => sum + value, 0) / values.length;
    if (average <= Number.EPSILON) continue;
    const unbalancePercent =
      (Math.max(...values.map((value) => Math.abs(value - average))) / average) * 100;
    const lowPhase = Math.max(...values.map((value) => belowThreshold(value, lowCurrentAmps)));
    brokenCycleChances.push(
      aboveThreshold(unbalancePercent, UNBALANCE_THRESHOLD_PERCENT) * lowPhase,
    );
  }
  const nearZeroChances = metrics.current.flatMap((current, index) => {
    const voltage = metrics.voltage[index];
    const perUnit = voltage ? voltagePerUnit(voltage) : null;
    if (perUnit === null) return [];
    const lowCurrent = maximum(
      current.fundamentalRmsByCycle
        .filter((value): value is number => value !== null)
        .map((value) => belowThreshold(value, lowCurrentAmps)),
    );
    if (lowCurrent === null) return [];
    return [lowCurrent * belowThreshold(perUnit, NEAR_ZERO_RATIO)];
  });
  const brokenConductor = both(maximum(brokenCycleChances), maximum(nearZeroChances));

  const largestLoadPercent =
    nominalCurrentAmps > Number.EPSILON
      ? maximum(metrics.current.map((channel) => channel.baselineRms / nominalCurrentAmps * 100))
      : null;
  const loading =
    largestLoadPercent === null
      ? null
      : aboveThreshold(largestLoadPercent, LOADING_THRESHOLD_PERCENT);

  return { change, neutral, lightning, ripple, groundRise, brokenConductor, harmonics, loading };
}

export function causeLikelihood(input: CauseLikelihoodInput): CauseLikelihood {
  const decisions = decisionChances(input);
  const yes = (key: DecisionKey) => decisions[key] ?? 0.5;
  const no = (key: DecisionKey) => 1 - yes(key);

  // Same tree as the flowchart. Lightning and ripple are parallel: PETIR if either says Ya.
  const reachesNeutral = yes("change");
  const reachesLightningChecks = reachesNeutral * yes("neutral");
  const noLightningSign = no("lightning") * no("ripple");
  const reachesGround = reachesLightningChecks * noLightningSign;
  const reachesUnbalance = reachesGround * no("groundRise");
  const reachesHarmonics = reachesUnbalance * no("brokenConductor");
  const reachesLoading = reachesNeutral * no("neutral");

  const share: Record<CauseKey, number> = {
    nsf: no("change"),
    lightning: reachesLightningChecks * (1 - noLightningSign),
    tree: reachesGround * yes("groundRise"),
    brokenConductor: reachesUnbalance * yes("brokenConductor"),
    animal: reachesHarmonics * yes("harmonics"),
    usf: reachesHarmonics * no("harmonics"),
    saggingConductor: reachesLoading * yes("loading"),
    flyingObject: reachesLoading * no("loading"),
  };
  const percent = Object.fromEntries(
    Object.entries(share).map(([key, value]) => [key, value * 100]),
  ) as Record<CauseKey, number>;
  const ranked = (Object.keys(percent) as CauseKey[])
    .map((key) => ({ key, label: CAUSE_LABELS[key], percent: percent[key] }))
    .sort((first, second) => second.percent - first.percent);

  return { decisions, percent, ranked };
}

/** "62%"; "<1%" / ">99%" near the ends so a rule-based score never reads as certain. */
export function formatLikelihood(percent: number) {
  if (percent > 0 && percent < 0.5) return "<1%";
  if (percent > 99.5 && percent < 100) return ">99%";
  return `${Math.round(percent)}%`;
}
