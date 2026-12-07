/** Phase colours after PUIL: R red, S yellow (darkened to read on white), T black, N blue. */
const CHANNEL_COLORS: Record<string, string> = {
  VR: "#d32f2f",
  VS: "#b88400",
  VT: "#24292f",
  IR: "#d32f2f",
  IS: "#b88400",
  IT: "#24292f",
  IN: "#1e40af",
};

/** "VR SIGLI" → "VR": the signal part of a channel name, without the feeder. */
export function channelPrefix(channelName: string) {
  return channelName.trim().split(/\s+/)[0] ?? channelName;
}

/** "VR SIGLI" / "IR SIGLI" → "R": the phase letter alone. */
export function phaseLetter(channelName: string) {
  return channelPrefix(channelName).replace(/^[IV]/, "") || channelName;
}

export function channelColor(channelName: string) {
  return CHANNEL_COLORS[channelPrefix(channelName).toUpperCase()] ?? "#0284c7";
}

/** Indonesian number formatting; "—" when there is no finite value. */
export function formatNumber(value: number | null | undefined, maximumFractionDigits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return value.toLocaleString("id-ID", { maximumFractionDigits });
}

/** A measured quantity with its unit; volts above 1 kV are shown in kV. */
export function formatQuantity(value: number | null | undefined, unit: string, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (unit === "V" && Math.abs(value) >= 1000) return `${formatNumber(value / 1000, digits)} kV`;
  return `${formatNumber(value, digits)} ${unit}`;
}

export function formatSigned(value: number | null | undefined, digits = 1) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${formatNumber(value, digits)}`;
}

export function formatStationTime(epochSeconds: number, withDate = false) {
  const date = new Date(epochSeconds * 1000);
  const pad = (value: number, size = 2) => String(value).padStart(size, "0");
  const time = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}.${pad(date.getUTCMilliseconds(), 3)}`;
  if (!withDate) return time;
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()} ${time}`;
}

/** "−100 ms", "0 ms", "+2,5 ms": time on the waveform axis, counted from the trigger. */
export function formatMsFromTrigger(milliseconds: number, digits = 0) {
  const factor = 10 ** digits;
  const rounded = Math.round(milliseconds * factor) / factor;
  if (rounded === 0) return "0 ms";
  return `${rounded > 0 ? "+" : "−"}${formatNumber(Math.abs(rounded), digits)} ms`;
}

/** Compact axis value ("20k", "−1,5M"), with a true minus sign to match the time axis. */
export function formatWaveformAxisValue(value: number) {
  return compactAxisValue(value).replace("-", "−");
}

function compactAxisValue(value: number) {
  const magnitude = Math.abs(value);
  const compactUnits = [
    { threshold: 1e12, divisor: 1e12, suffix: "T" },
    { threshold: 1e9, divisor: 1e9, suffix: "G" },
    { threshold: 1e6, divisor: 1e6, suffix: "M" },
    { threshold: 1e3, divisor: 1e3, suffix: "k" },
  ];
  const compactUnit = compactUnits.find(({ threshold }) => magnitude >= threshold);
  if (compactUnit) {
    return `${formatNumber(value / compactUnit.divisor, 1)}${compactUnit.suffix}`;
  }
  return formatNumber(value, 2);
}
