import type { ChecklistMetrics } from "./types";

export type LightningActivity = "unset" | "yes" | "no";
export type MeasurementState = "yes" | "no" | "unknown" | "manual";

export interface ChecklistMeasurementRow {
  key: string;
  analysis: string;
  signal: string;
  before: string;
  during: string;
  result: string;
  state: MeasurementState;
  stateLabel: string;
  input?: "lightning";
}

interface ChecklistMeasurementOptions {
  metrics: ChecklistMetrics | null;
  metricsError: string;
  hasFeeder: boolean;
  lineFrequencyHz: number;
  sampleRateHz: number;
  changeThresholdPercent: number;
  rippleThresholdPercent: number;
  nominalCurrentAmps: number;
  groundThresholdAmps: number;
  lightningActivity: LightningActivity;
}

function formatValue(value: number, unit: string) {
  return `${value.toLocaleString("id-ID", { maximumFractionDigits: 2 })} ${unit}`;
}

function formatDelta(value: number, unit: string) {
  return `${value > 0 ? "+" : ""}${formatValue(value, unit)}`;
}

function stateFor(value: boolean | null): Pick<ChecklistMeasurementRow, "state" | "stateLabel"> {
  if (value === null) return { state: "unknown", stateLabel: "Data belum cukup" };
  return value
    ? { state: "yes", stateLabel: "Terpenuhi" }
    : { state: "no", stateLabel: "Tidak terpenuhi" };
}

export function calculateChecklistRows({
  metrics,
  metricsError,
  hasFeeder,
  lineFrequencyHz,
  sampleRateHz,
  changeThresholdPercent,
  rippleThresholdPercent,
  nominalCurrentAmps,
  groundThresholdAmps,
  lightningActivity,
}: ChecklistMeasurementOptions): ChecklistMeasurementRow[] {
  const rows: ChecklistMeasurementRow[] = [];
  const pendingDetail = !hasFeeder
    ? "Feeder lengkap tidak tersedia."
    : metricsError || "Menunggu pengukuran dari rekaman.";

  if (metrics) {
    const signalChannels = [...metrics.voltage, ...metrics.current];
    const changedChannels = signalChannels.filter(
      (channel) =>
        channel.changePercent !== null &&
        Math.abs(channel.changePercent) >= changeThresholdPercent,
    );
    const incompleteChangeData = signalChannels.some(
      (channel) => channel.changePercent === null,
    );
    const changeDetected =
      changedChannels.length > 0 ? true : incompleteChangeData ? null : false;

    for (const [analysis, channels] of [
      ["Perubahan tegangan", metrics.voltage],
      ["Perubahan arus", metrics.current],
    ] as const) {
      for (const channel of channels) {
        const phaseChanged =
          channel.changePercent === null
            ? null
            : Math.abs(channel.changePercent) >= changeThresholdPercent;
        rows.push({
          key: `${analysis}-${channel.name}`,
          analysis,
          signal: channel.name,
          before: formatValue(channel.baselineRms, channel.unit),
          during: formatValue(channel.eventRms, channel.unit),
          result: `Δ ${formatDelta(channel.deltaRms, channel.unit)} · perubahan ${
            channel.changePercent === null
              ? "—"
              : `${channel.changePercent > 0 ? "+" : ""}${channel.changePercent.toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`
          }`,
          ...stateFor(phaseChanged),
        });
      }
    }

    rows.push({
      key: "change-summary",
      analysis: "Perubahan arus/tegangan",
      signal: "Gabungan",
      before: "—",
      during: "—",
      result: `${changedChannels.length} fasa melewati ambang ${changeThresholdPercent}%`,
      ...stateFor(changeDetected),
    });

    const groundMagnitudes = metrics.groundFundamentalMagnitudeByCycle.filter(
      (value): value is number => value !== null,
    );
    const maximumGroundMagnitude =
      groundMagnitudes.length > 0 ? Math.max(...groundMagnitudes) : null;
    const inDetected =
      maximumGroundMagnitude === null
        ? null
        : maximumGroundMagnitude >= groundThresholdAmps;
    rows.push({
      key: "neutral-current",
      analysis: "Arus netral (IN)",
      signal: "IN",
      before: formatValue(metrics.ground.baselineRms, metrics.ground.unit),
      during: formatValue(metrics.ground.eventRms, metrics.ground.unit),
      result: `Δ ${formatDelta(metrics.ground.deltaRms, metrics.ground.unit)} · puncak fundamental ${
        maximumGroundMagnitude === null
          ? "—"
          : formatValue(maximumGroundMagnitude, metrics.ground.unit)
      } · ambang ${formatValue(groundThresholdAmps, metrics.ground.unit)}`,
      ...stateFor(inDetected),
    });
  } else {
    rows.push({
      key: "pending",
      analysis: "Pengukuran arus dan tegangan",
      signal: "—",
      before: "—",
      during: "—",
      result: pendingDetail,
      ...stateFor(null),
    });
  }

  const lightningState =
    lightningActivity === "yes" ? true : lightningActivity === "no" ? false : null;
  rows.push({
    key: "lightning",
    analysis: "Aktivitas petir",
    signal: "Input pengguna",
    before: "—",
    during: lightningActivity === "yes" ? "Ya" : lightningActivity === "no" ? "Tidak" : "Belum diisi",
    result: "Konfirmasi diisi manual.",
    ...stateFor(lightningState),
    input: "lightning",
  });

  if (metrics) {
    const rippleCycleCount =
      metrics.voltage.length > 0
        ? Math.min(...metrics.voltage.map((channel) => channel.ripplePercentByCycle.length))
        : 0;
    const completeRippleCycles = Array.from({ length: rippleCycleCount }, (_, index) => index)
      .filter((index) =>
        metrics.voltage.every((channel) => channel.ripplePercentByCycle[index] !== null),
      );
    const rippleDetected = completeRippleCycles.some((index) =>
      metrics.voltage.every((channel) => {
        const ripplePercent = channel.ripplePercentByCycle[index];
        return ripplePercent !== null && ripplePercent >= rippleThresholdPercent;
      }),
    );
    const rippleNotDetected = completeRippleCycles.length > 0 && !rippleDetected;

    for (const channel of metrics.voltage) {
      const ripplePercent = channel.ripplePercent;
      const phaseRipple =
        ripplePercent === null ? null : ripplePercent >= rippleThresholdPercent;
      rows.push({
        key: `ripple-${channel.name}`,
        analysis: "Ripple tegangan",
        signal: channel.name,
        before: "—",
        during: "Per siklus",
        result: `Residu/fundamental ${ripplePercent === null ? "—" : `${ripplePercent.toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`} · ambang ${rippleThresholdPercent}%`,
        ...stateFor(phaseRipple),
      });
    }
    rows.push({
      key: "ripple-three-phase",
      analysis: "Ripple tiga fasa serentak",
      signal: "VR + VS + VT",
      before: "—",
      during: "Siklus yang sama",
      result: rippleDetected
        ? "Ketiga fasa melewati ambang pada siklus yang sama."
        : rippleNotDetected
          ? "Belum semua fasa melewati ambang pada siklus yang sama."
          : "Data siklus serentak belum cukup.",
      ...stateFor(rippleDetected ? true : rippleNotDetected ? false : null),
    });

    const phaseLoads = metrics.current.map((channel) => ({
      channel,
      percent: (channel.baselineRms / nominalCurrentAmps) * 100,
    }));
    const maximumLoadPercent =
      phaseLoads.length > 0 ? Math.max(...phaseLoads.map((item) => item.percent)) : null;
    rows.push({
      key: "pre-fault-loading",
      analysis: "Beban pra-gangguan",
      signal: "Arus per fasa",
      before: phaseLoads
        .map(({ channel }) => `${channel.name} ${formatValue(channel.baselineRms, channel.unit)}`)
        .join(" · "),
      during: "—",
      result: `${phaseLoads
        .map(({ channel, percent }) => `${channel.name} ${percent.toFixed(1)}% nominal`)
        .join(" · ")} · ambang 80%`,
      ...stateFor(maximumLoadPercent === null ? null : maximumLoadPercent >= 80),
    });

    const groundRmsByCycle = metrics.groundFundamentalRmsByCycle;
    const groundInPuLow = nominalCurrentAmps * 0.6;
    const groundInPuHigh = nominalCurrentAmps * 0.9;
    const cycleDurationMs =
      (Math.round(sampleRateHz / lineFrequencyHz) / sampleRateHz) * 1000;
    let currentGroundRun = 0;
    let longestGroundRun = 0;
    for (const magnitude of groundRmsByCycle) {
      if (magnitude !== null && magnitude >= groundInPuLow && magnitude <= groundInPuHigh) {
        currentGroundRun += 1;
        longestGroundRun = Math.max(longestGroundRun, currentGroundRun);
      } else {
        currentGroundRun = 0;
      }
    }
    const longestGroundDurationMs = longestGroundRun * cycleDurationMs;
    const hasGroundCycleData = groundRmsByCycle.some((value) => value !== null);
    rows.push({
      key: "ground-duration",
      analysis: "IN pada 0,6–0,9 pu",
      signal: "Durasi kontinu",
      before: "—",
      during: "Rentang kejadian",
      result: `${longestGroundDurationMs.toFixed(0)} ms · syarat ≥120 ms`,
      ...stateFor(hasGroundCycleData ? longestGroundDurationMs >= 120 : null),
    });

    const currentCycleCount =
      metrics.current.length > 0
        ? Math.min(...metrics.current.map((channel) => channel.fundamentalRmsByCycle.length))
        : 0;
    let hasCurrentCycleData = false;
    let maximumUnbalancePercent = 0;
    let brokenConductorDetected = false;
    let droppedPhases: string[] = [];

    for (let cycleIndex = 0; cycleIndex < currentCycleCount; cycleIndex += 1) {
      const currentValues = metrics.current.map(
        (channel) => channel.fundamentalRmsByCycle[cycleIndex],
      );
      const validCurrents = currentValues.filter(
        (value): value is number => value !== null,
      );
      if (validCurrents.length !== metrics.current.length) continue;

      const average = validCurrents.reduce((sum, value) => sum + value, 0) / validCurrents.length;
      if (average <= Number.EPSILON) continue;

      hasCurrentCycleData = true;
      const unbalancePercent =
        (Math.max(...validCurrents.map((value) => Math.abs(value - average))) / average) * 100;
      maximumUnbalancePercent = Math.max(maximumUnbalancePercent, unbalancePercent);
      const lowPhases = validCurrents
        .map((value, index) =>
          value <= nominalCurrentAmps * 0.1 ? metrics.current[index].name : null,
        )
        .filter((name): name is string => name !== null);
      if (unbalancePercent >= 10 && lowPhases.length > 0) {
        brokenConductorDetected = true;
        if (droppedPhases.length === 0) droppedPhases = lowPhases;
      }
    }

    rows.push({
      key: "current-unbalance",
      analysis: "Unbalance arus",
      signal: "Fasa terendah",
      before: "—",
      during: "Per siklus",
      result: hasCurrentCycleData
        ? `${maximumUnbalancePercent.toFixed(1)}% · ${
            droppedPhases.length > 0
              ? `${droppedPhases.join(", ")} ≤10% nominal pada siklus yang sama`
              : "tidak ada fasa ≤10% nominal"
          }`
        : "Data siklus belum cukup.",
      ...stateFor(hasCurrentCycleData ? brokenConductorDetected : null),
    });
  }

  rows.push({
    key: "harmonics",
    analysis: "Harmonik 2/4/6 dan THD",
    signal: "Manual / ditunda",
    before: "—",
    during: "—",
    result: "Spektrum batang tersedia di tab Grafik; interpretasi kriteria tetap manual.",
    state: "manual",
    stateLabel: "Ditunda",
  });

  return rows;
}
