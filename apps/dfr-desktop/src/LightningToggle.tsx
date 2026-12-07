import type { LightningActivity } from "./criteria";

const OPTIONS: [LightningActivity, string, string][] = [
  ["yes", "Ya", "Aktivitas petir: Ya"],
  ["no", "Tidak", "Aktivitas petir: Tidak"],
  ["unset", "—", "Belum diisi"],
];

/** Manual lightning-activity confirmation, shared by every tab. */
export function LightningToggle({
  value,
  onChange,
}: {
  value: LightningActivity;
  onChange: (value: LightningActivity) => void;
}) {
  return (
    <div className="lightning-toggle" role="group" aria-label="Aktivitas petir">
      {OPTIONS.map(([option, label, title]) => (
        <button
          key={option}
          type="button"
          title={title}
          data-option={option}
          aria-pressed={value === option}
          onClick={() => onChange(option)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
