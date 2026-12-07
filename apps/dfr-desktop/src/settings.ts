/** User-adjustable analysis parameters, kept together so every view reads the same values. */
export interface AnalysisSettings {
  lineLengthKm: number;
  x1OhmPerKm: number;
  nominalCurrentAmps: number;
  /** Phase-fault threshold as a multiple of nominal current. */
  phaseRatio: number;
  /** Ground-fault (IN) threshold as a multiple of nominal current. */
  groundRatio: number;
  changeThresholdPercent: number;
  rippleThresholdPercent: number;
}

export type SettingKey = keyof AnalysisSettings;

export interface SettingField {
  key: SettingKey;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  hint: string;
}

/** Example values; adjust to the feeder's protection data. */
export const DEFAULT_SETTINGS: AnalysisSettings = {
  lineLengthKm: 100,
  x1OhmPerKm: 0.4,
  nominalCurrentAmps: 500,
  phaseRatio: 1.5,
  groundRatio: 0.3,
  changeThresholdPercent: 10,
  rippleThresholdPercent: 10,
};

export const SETTING_FIELDS: Record<SettingKey, SettingField> = {
  lineLengthKm: { key: "lineLengthKm", label: "L", unit: "km", min: 1, max: 400, step: 1, hint: "Panjang saluran" },
  x1OhmPerKm: { key: "x1OhmPerKm", label: "X1", unit: "Ω/km", min: 0.1, max: 1, step: 0.01, hint: "Reaktansi urutan positif per km" },
  nominalCurrentAmps: { key: "nominalCurrentAmps", label: "In", unit: "A", min: 10, max: 3000, step: 10, hint: "Arus nominal: basis pu dan dasar semua ambang arus" },
  phaseRatio: { key: "phaseRatio", label: "Pickup fasa", unit: "×In", min: 1.1, max: 5, step: 0.1, hint: "Ambang arus fasa untuk klasifikasi gangguan" },
  groundRatio: { key: "groundRatio", label: "Pickup IN", unit: "×In", min: 0.05, max: 2, step: 0.05, hint: "Ambang puncak arus netral untuk klasifikasi dan kriteria \"Terdapat IN?\"" },
  changeThresholdPercent: { key: "changeThresholdPercent", label: "ΔRMS", unit: "%", min: 0.1, max: 100, step: 0.1, hint: "Ambang perubahan RMS arus atau tegangan" },
  rippleThresholdPercent: { key: "rippleThresholdPercent", label: "Ripple", unit: "%", min: 0.1, max: 100, step: 0.1, hint: "Ambang ripple tegangan per fasa (residu ÷ fundamental)" },
};

export function clampSetting(key: SettingKey, value: number) {
  const { min, max } = SETTING_FIELDS[key];
  return Math.min(max, Math.max(min, value));
}

export function groundThresholdAmps(settings: AnalysisSettings) {
  return settings.nominalCurrentAmps * settings.groundRatio;
}

export function phaseThresholdAmps(settings: AnalysisSettings) {
  return settings.nominalCurrentAmps * settings.phaseRatio;
}
