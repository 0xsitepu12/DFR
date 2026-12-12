import { invoke } from "@tauri-apps/api/core";
import { causeLikelihood, type CauseLikelihood } from "./causeLikelihood";
import { evaluateCriteria, type Criteria, type LightningActivity } from "./criteria";
import { evaluateFaultTree, type FaultTree } from "./faultTree";
import { groundThresholdAmps, type AnalysisSettings } from "./settings";
import type { AnalysisSummary, ChecklistMetrics, HarmonicSpectrum, RecordSummary } from "./types";

/** Markers ±50 ms around the trigger, as the Analisis tab sets them when a record opens. */
export const COMPARISON_MARKER_HALF_WIDTH_MS = 50;

/** The settings the backend reads; the thresholds of the criteria are applied afterwards. */
export type BackendSettings = Pick<
  AnalysisSettings,
  "lineLengthKm" | "x1OhmPerKm" | "x0OhmPerKm" | "nominalCurrentAmps" | "phaseRatio" | "groundRatio"
>;

/** Everything the backend measures for one recording of a comparison. */
export interface ComparisonMeasurement {
  path: string;
  record: RecordSummary;
  feederName: string;
  /** The analysis point: the trigger sample. */
  sample: number;
  /** Marker times in ms from the start of the recording. */
  durationMarkers: [number, number];
  metrics: ChecklistMetrics;
  harmonics: HarmonicSpectrum;
  classification: AnalysisSummary;
}

export interface ComparisonEvaluation {
  criteria: Criteria;
  tree: FaultTree;
  likelihood: CauseLikelihood;
}

/**
 * Loads one recording into the backend and measures it as the Analisis tab would, at the
 * trigger with ±50 ms markers. The backend holds one recording at a time, so callers must not
 * run two of these at once.
 */
export async function measureRecordingForComparison(
  path: string,
  settings: BackendSettings,
  feederName: string | null,
): Promise<ComparisonMeasurement> {
  const record = await invoke<RecordSummary>("load_record", { path });
  const feeder = record.feeders.find((item) => item.name === feederName) ?? record.feeders[0];
  if (!feeder) throw new Error("Rekaman tidak memiliki feeder yang dapat dianalisis.");

  const durationMs = Math.max(0, (record.sampleCount - 1) / record.sampleRateHz * 1000);
  const triggerMs = record.triggerSampleIndex / record.sampleRateHz * 1000;
  const durationMarkers: [number, number] = [
    Math.max(0, triggerMs - COMPARISON_MARKER_HALF_WIDTH_MS),
    Math.min(durationMs, triggerMs + COMPARISON_MARKER_HALF_WIDTH_MS),
  ];
  const eventRange = {
    feederName: feeder.name,
    eventStartSample: Math.round(durationMarkers[0] * record.sampleRateHz / 1000),
    eventEndSample: Math.round(durationMarkers[1] * record.sampleRateHz / 1000),
  };

  const metrics = await invoke<ChecklistMetrics>("measure_checklist_signals", eventRange);
  const harmonics = await invoke<HarmonicSpectrum>("measure_harmonics", eventRange);
  const classification = await invoke<AnalysisSummary>("analyze_record", {
    request: {
      feederName: feeder.name,
      sample: record.triggerSampleIndex,
      lineLengthKm: settings.lineLengthKm,
      x1OhmPerKm: settings.x1OhmPerKm,
      x0OhmPerKm: settings.x0OhmPerKm,
      nominalCurrentAmps: settings.nominalCurrentAmps,
      phaseRatio: settings.phaseRatio,
      groundRatio: settings.groundRatio,
      eventStartSample: eventRange.eventStartSample,
      eventEndSample: eventRange.eventEndSample,
    },
  });

  return {
    path,
    record,
    feederName: feeder.name,
    sample: record.triggerSampleIndex,
    durationMarkers,
    metrics,
    harmonics,
    classification,
  };
}

/** The flowchart criteria, route and cause scores of one measured recording. */
export function evaluateComparison(
  measurement: ComparisonMeasurement,
  settings: AnalysisSettings,
  lightningActivity: LightningActivity,
): ComparisonEvaluation {
  const { metrics, record, classification } = measurement;
  const shared = {
    changeThresholdPercent: settings.changeThresholdPercent,
    rippleThresholdPercent: settings.rippleThresholdPercent,
    nominalCurrentAmps: settings.nominalCurrentAmps,
    groundThresholdAmps: groundThresholdAmps(settings),
    sampleRateHz: record.sampleRateHz,
    lineFrequencyHz: record.lineFrequencyHz,
    triggerSampleIndex: record.triggerSampleIndex,
    lightningActivity,
    animalCriteriaMet: classification.animalCriteriaMet,
  };
  const criteria = evaluateCriteria(metrics, shared);
  return {
    criteria,
    tree: evaluateFaultTree(criteria),
    likelihood: causeLikelihood({ metrics, ...shared }),
  };
}
