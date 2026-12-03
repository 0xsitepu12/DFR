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

export interface AnalysisSummary {
  faultType: string;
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
