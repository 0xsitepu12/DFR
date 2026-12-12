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

export type DigitalSignalKind =
  | "breaker"
  | "trip"
  | "reclose"
  | "protection"
  | "teleprotection"
  | "other";

/** One digital channel of a bay, as `get_digital_signals` reports it. */
export interface DigitalSignal {
  name: string;
  bay: string;
  /** The channel name without the bay, e.g. "CB STATUS PHASA T". */
  signal: string;
  kind: DigitalSignalKind;
  phase: "R" | "S" | "T" | null;
  /** Breakers only: whether a high state means the breaker is open (lepas). */
  highMeansOpen: boolean;
  initialState: boolean;
  /** Sample indices where the state flips; flickers under 1 ms are left out. */
  changes: number[];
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
  /** IR, IS, IT fundamental RMS per cycle over the whole recording. */
  currentFundamentalRmsByCycleFullRecord: (number | null)[][];
  /** VR, VS, VT fundamental RMS per cycle over the whole recording. */
  voltageFundamentalRmsByCycleFullRecord: (number | null)[][];
  /** VRS, VST, VTR fundamental RMS per cycle over the whole recording, in the source unit. */
  lineToLineVoltageFundamentalRmsByCycleFullRecord: (number | null)[][];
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
  animalCriteriaMet: boolean | null;
  /** IR, IS or IT of a single-phase-to-ground fault: the channel whose harmonics decide HEWAN. */
  faultedCurrentChannel: string | null;
  location: LocationSummary | null;
  locationMessage: string | null;
}

export interface LocationSummary {
  distanceKm: number;
  percentOfLine: number;
  outsideLine: boolean;
  /** k0 applied to a phase-to-ground loop; null for loops that need none. */
  residualCompensation: number | null;
}
