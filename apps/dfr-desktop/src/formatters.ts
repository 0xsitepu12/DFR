import type { AnalysisSummary } from "./types";

const CHANNEL_COLORS: Record<string, string> = {
  VR: "#dc4f4f",
  VS: "#d7a62a",
  VT: "#4b8ff0",
  IR: "#dc4f4f",
  IS: "#d7a62a",
  IT: "#4b8ff0",
  IN: "#a77bf3",
};

export function channelColor(name: string) {
  const prefix = name.split(" ")[0].toUpperCase();
  return CHANNEL_COLORS[prefix] ?? "#2eafff";
}

export function formatStationTime(epochSeconds: number, withDate = false) {
  const date = new Date(epochSeconds * 1000);
  const pad = (value: number, size = 2) => String(value).padStart(size, "0");
  const time = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}.${pad(date.getUTCMilliseconds(), 3)}`;
  if (!withDate) return time;
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()} ${time}`;
}

export function formatWaveformAxisValue(value: number) {
  const magnitude = Math.abs(value);
  const compactUnits = [
    { threshold: 1e12, divisor: 1e12, suffix: "T" },
    { threshold: 1e9, divisor: 1e9, suffix: "G" },
    { threshold: 1e6, divisor: 1e6, suffix: "M" },
    { threshold: 1e3, divisor: 1e3, suffix: "k" },
  ];
  const compactUnit = compactUnits.find(({ threshold }) => magnitude >= threshold);
  if (compactUnit) {
    const scaled = value / compactUnit.divisor;
    return `${scaled.toLocaleString("id-ID", { maximumFractionDigits: 1 })}${compactUnit.suffix}`;
  }
  return value.toLocaleString("id-ID", { maximumFractionDigits: 2 });
}

export function faultClass(severity: AnalysisSummary["severity"]) {
  return `severity severity-${severity}`;
}
