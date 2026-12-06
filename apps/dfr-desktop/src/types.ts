export interface RecordSummary {
  stationName: string;
  deviceName: string;
  lineFrequencyHz: number;
  sampleRateHz: number;
  sampleCount: number;
  triggerSampleIndex: number;
  startEpochSecondsLocal: number;
  channels: ChannelSummary[];
  feeders: FeederSummary[];
  incompleteFeeders: IncompleteFeeder[];
}

export interface ChannelSummary {
  name: string;
  unit: string;
  min_value: number;
  max_value: number;
  digital: boolean;
}

export interface FeederSummary {
  name: string;
  vr: string;
  vs: string;
  vt: string;
  ir: string;
  is: string;
  it: string;
  ground: string;
}

export interface IncompleteFeeder {
  name: string;
  missing: string[];
}

export interface WavePoint {
  x: number;
  y: number;
}

export interface WaveSeries {
  name: string;
  unit: string;
  min_value: number;
  max_value: number;
  points: WavePoint[];
}

export interface ChecklistMetrics {
  baselineStartSample: number;
  baselineEndSample: number;
  eventStartSample: number;
  eventEndSample: number;
  voltage: VoltageRmsChange[];
  current: CurrentRmsChange[];
  ground: ChannelRmsChange;
  groundFundamentalMagnitudeByCycle: (number | null)[];
  groundFundamentalRmsByCycle: (number | null)[];
  /** IN fundamental RMS per cycle over the whole recording (not limited to the markers). */
  groundFundamentalRmsByCycleFullRecord: (number | null)[];
}

export interface HarmonicSpectrum {
  harmonicOrders: number[];
  voltage: HarmonicChannel[];
  current: HarmonicChannel[];
}

export interface HarmonicChannel {
  name: string;
  unit: string;
  harmonicPercent: (number | null)[];
  thdPercent: number | null;
}

export interface VoltageRmsChange extends ChannelRmsChange {
  ripplePercent: number | null;
  ripplePercentByCycle: (number | null)[];
}

export interface CurrentRmsChange extends ChannelRmsChange {
  fundamentalRmsByCycle: (number | null)[];
}

export interface ChannelRmsChange {
  name: string;
  unit: string;
  baselineRms: number;
  eventRms: number;
  deltaRms: number;
  changePercent: number | null;
}

export interface AnalysisSummary {
  faultType: string;
  cause: string;
  animalCriteriaMet: boolean | null;
  severity: "normal" | "warning" | "danger";
  phaseThresholdAmps: number;
  groundThresholdAmps: number;
  location: LocationSummary | null;
  locationMessage: string | null;
}

export interface LocationSummary {
  distanceKm: number;
  percentOfLine: number;
  outsideLine: boolean;
}
