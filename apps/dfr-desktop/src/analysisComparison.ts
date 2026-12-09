import { invoke } from "@tauri-apps/api/core";
import { causeLikelihood, type CauseLikelihood } from "./causeLikelihood";
import { evaluateCriteria, type Criteria, type LightningActivity } from "./criteria";
import { evaluateFaultTree, type FaultTree } from "./faultTree";
import { groundThresholdAmps, type AnalysisSettings } from "./settings";
import type { AnalysisSummary, ChecklistMetrics, RecordSummary } from "./types";

const MARKER_HALF_WIDTH_MS = 50;

export interface AnalysisComparisonResult {
  path: string;
  stationName: string;
  deviceName: string;
  feederName: string;
  sample: number;
  sampleTimeSeconds: number;
  calculatedAt: string;
  classification: AnalysisSummary;
  criteria: Criteria;
  tree: FaultTree;
  likelihood: CauseLikelihood;
}

export async function analyzeRecordingForComparison(
  path: string,
  settings: AnalysisSettings,
): Promise<AnalysisComparisonResult> {
  const record = await invoke<RecordSummary>("load_record", { path });
  const feeder = record.feeders[0];
  if (!feeder) throw new Error("Rekaman tidak memiliki feeder yang dapat dianalisis.");

  const durationMs = Math.max(0, (record.sampleCount - 1) / record.sampleRateHz * 1000);
  const triggerMs = record.triggerSampleIndex / record.sampleRateHz * 1000;
  const eventStartSample = Math.round(
    Math.max(0, triggerMs - MARKER_HALF_WIDTH_MS) * record.sampleRateHz / 1000,
  );
  const eventEndSample = Math.round(
    Math.min(durationMs, triggerMs + MARKER_HALF_WIDTH_MS) * record.sampleRateHz / 1000,
  );

  const metrics = await invoke<ChecklistMetrics>("measure_checklist_signals", {
    feederName: feeder.name,
    eventStartSample,
    eventEndSample,
  });
  const classification = await invoke<AnalysisSummary>("analyze_record", {
    request: {
      feederName: feeder.name,
      sample: record.triggerSampleIndex,
      lineLengthKm: settings.lineLengthKm,
      x1OhmPerKm: settings.x1OhmPerKm,
      nominalCurrentAmps: settings.nominalCurrentAmps,
      phaseRatio: settings.phaseRatio,
      groundRatio: settings.groundRatio,
      eventStartSample,
      eventEndSample,
    },
  });

  const lightningActivity: LightningActivity = "unset";
  const criteriaSettings = {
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
  const criteria = evaluateCriteria(metrics, criteriaSettings);
  const tree = evaluateFaultTree(criteria);
  const likelihood = causeLikelihood({
    metrics,
    animalCriteriaMet: classification.animalCriteriaMet,
    lightningActivity,
    changeThresholdPercent: settings.changeThresholdPercent,
    rippleThresholdPercent: settings.rippleThresholdPercent,
    nominalCurrentAmps: settings.nominalCurrentAmps,
    groundThresholdAmps: groundThresholdAmps(settings),
    sampleRateHz: record.sampleRateHz,
    lineFrequencyHz: record.lineFrequencyHz,
    triggerSampleIndex: record.triggerSampleIndex,
  });

  return {
    path,
    stationName: record.stationName,
    deviceName: record.deviceName,
    feederName: feeder.name,
    sample: record.triggerSampleIndex,
    sampleTimeSeconds: record.triggerSampleIndex / record.sampleRateHz,
    calculatedAt: new Date().toISOString(),
    classification,
    criteria,
    tree,
    likelihood,
  };
}
