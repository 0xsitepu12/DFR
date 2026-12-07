import { useEffect, useState, type InputHTMLAttributes } from "react";

/**
 * A number field that lets the user type freely (e.g. "0," on the way to "0,5") and only
 * commits values inside [min, max]; leaving the field restores the last committed value.
 */
export function NumberInput({
  value,
  min,
  max,
  step,
  onCommit,
  ...inputProps
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  onCommit: (value: number) => void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "min" | "max" | "step" | "onChange">) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => setDraft(String(value)), [value]);

  const parse = (text: string) => Number(text.replace(",", "."));
  const inRange = (next: number) => Number.isFinite(next) && next >= min && next <= max;

  return (
    <input
      {...inputProps}
      type="number"
      inputMode="decimal"
      min={min}
      max={max}
      step={step}
      value={draft}
      onChange={(event) => {
        setDraft(event.target.value);
        const next = parse(event.target.value);
        if (inRange(next)) onCommit(next);
      }}
      onBlur={() => {
        const next = parse(draft);
        if (Number.isFinite(next)) onCommit(Math.min(max, Math.max(min, next)));
        else setDraft(String(value));
      }}
    />
  );
}
