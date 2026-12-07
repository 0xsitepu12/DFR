import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

export interface InvokeResult<T> {
  data: T | null;
  error: string;
}

interface InvokeOptions {
  /** Wait this long after the last change before calling (for slider-driven arguments). */
  delayMs?: number;
  /** Refetch when this changes even if the arguments did not (e.g. a newly opened file). */
  resetKey?: unknown;
}

/**
 * Calls a Tauri command whenever its arguments change and keeps only the latest answer;
 * replies to superseded calls are dropped. `null` arguments skip the call.
 */
export function useInvoke<T>(
  command: string,
  args: Record<string, unknown> | null,
  { delayMs = 0, resetKey }: InvokeOptions = {},
): InvokeResult<T> {
  const argsKey = args === null ? null : JSON.stringify(args);
  const [result, setResult] = useState<InvokeResult<T>>({ data: null, error: "" });

  useEffect(() => {
    setResult({ data: null, error: "" });
    if (argsKey === null) return;

    let current = true;
    const call = () =>
      invoke<T>(command, JSON.parse(argsKey)).then(
        (data) => {
          if (current) setResult({ data, error: "" });
        },
        (reason: unknown) => {
          if (current) setResult({ data: null, error: String(reason) });
        },
      );
    const timer = delayMs > 0 ? window.setTimeout(call, delayMs) : undefined;
    if (timer === undefined) void call();

    return () => {
      current = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [argsKey, command, delayMs, resetKey]);

  return result;
}
