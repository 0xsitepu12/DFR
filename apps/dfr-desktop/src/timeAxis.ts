/** Time-axis ticks shared by the charts that count milliseconds from the trigger. */
/** A round tick spacing (1, 2 or 5 × 10ⁿ) that splits `range` into about `count` intervals. */
function niceStep(range: number, count: number) {
  const raw = range / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / magnitude;
  return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * magnitude;
}

/** Time ticks on whole steps counted from the trigger, so "0 ms" always sits on the trigger. */
export function triggerAnchoredTicks(min: number, max: number, triggerMs: number) {
  if (!(max > min)) return [];
  const step = niceStep(max - min, 10);
  const first = Math.ceil((min - triggerMs) / step);
  const last = Math.floor((max - triggerMs) / step);
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, offset) => ({
    value: triggerMs + (first + offset) * step,
  }));
}

/** Decimals the time labels need when zoomed below 1 ms per tick. */
export function tickDigits(ticks: { value: number }[]) {
  const step = ticks.length > 1 ? Math.abs(ticks[1].value - ticks[0].value) : 1;
  return step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step) - 1e-9));
}
