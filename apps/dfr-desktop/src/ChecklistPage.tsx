import { useMemo } from "react";
import { calculateChecklistRows, type LightningActivity } from "./checklist";
import type { DurationMarkers } from "./WaveformChart";
import type { ChecklistMetrics, FeederSummary, RecordSummary } from "./types";

export function ChecklistPage({
  record,
  feeder,
  durationMarkers,
  metrics,
  metricsError,
  changeThresholdPercent,
  onChangeThresholdPercent,
  rippleThresholdPercent,
  onRippleThresholdPercentChange,
  nominalCurrentAmps,
  groundThresholdAmps,
  lightningActivity,
  onLightningActivityChange,
}: {
  record: RecordSummary;
  feeder: FeederSummary | null;
  durationMarkers: DurationMarkers;
  metrics: ChecklistMetrics | null;
  metricsError: string;
  changeThresholdPercent: number;
  onChangeThresholdPercent: (value: number) => void;
  rippleThresholdPercent: number;
  onRippleThresholdPercentChange: (value: number) => void;
  nominalCurrentAmps: number;
  groundThresholdAmps: number;
  lightningActivity: LightningActivity;
  onLightningActivityChange: (value: LightningActivity) => void;
}) {
  const rows = useMemo(
    () =>
      calculateChecklistRows({
        metrics,
        metricsError,
        hasFeeder: feeder !== null,
        lineFrequencyHz: record.lineFrequencyHz,
        sampleRateHz: record.sampleRateHz,
        changeThresholdPercent,
        rippleThresholdPercent,
        nominalCurrentAmps,
        groundThresholdAmps,
        lightningActivity,
      }),
    [
      changeThresholdPercent,
      feeder,
      groundThresholdAmps,
      lightningActivity,
      metrics,
      metricsError,
      nominalCurrentAmps,
      record.lineFrequencyHz,
      record.sampleRateHz,
      rippleThresholdPercent,
    ],
  );

  return (
    <section className="page-content checklist-page">
      <header className="checklist-heading">
        <div>
          <div className="eyebrow">DATA PENGUKURAN DFR</div>
          <h1>Hasil analisis rekaman</h1>
          <p>
            Nilai sebelum dan selama rentang kejadian, ripple tegangan, serta hasil kriteria lanjutan.
          </p>
        </div>
      </header>

      <div className="checklist-controls" aria-label="Ambang pengukuran">
        <span className="checklist-window">
          Feeder: {feeder?.name ?? "tidak tersedia"} · rentang{" "}
          {(durationMarkers[0] / 1000).toFixed(4)}–{(durationMarkers[1] / 1000).toFixed(4)} s
        </span>
        <label className="checklist-threshold">
          Ambang perubahan
          <span>
            <input
              type="number"
              min="0.1"
              max="100"
              step="0.1"
              value={changeThresholdPercent}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value) && value > 0) onChangeThresholdPercent(value);
              }}
            />
            %
          </span>
        </label>
        <label className="checklist-threshold">
          Ambang ripple
          <span>
            <input
              type="number"
              min="0.1"
              max="100"
              step="0.1"
              value={rippleThresholdPercent}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value) && value > 0) onRippleThresholdPercentChange(value);
              }}
            />
            %
          </span>
        </label>
      </div>

      <div className="checklist-table-wrap">
        <table className="checklist-table">
          <thead>
            <tr>
              <th scope="col">Analisis</th>
              <th scope="col">Fasa / parameter</th>
              <th scope="col">Sebelum rentang</th>
              <th scope="col">Saat rentang</th>
              <th scope="col">Selisih / hasil</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr className="checklist-row" key={row.key}>
                <th scope="row" className="checklist-analysis">{row.analysis}</th>
                <td className="checklist-criterion">{row.signal}</td>
                <td className="checklist-measurement">{row.before}</td>
                <td className="checklist-measurement">
                  {row.input === "lightning" ? (
                    <select
                      className="checklist-lightning-select"
                      aria-label="Aktivitas petir"
                      value={lightningActivity}
                      onChange={(event) => {
                        const value = event.target.value;
                        if (value === "unset" || value === "yes" || value === "no") {
                          onLightningActivityChange(value);
                        }
                      }}
                    >
                      <option value="unset">Belum diisi</option>
                      <option value="yes">Ya, ada</option>
                      <option value="no">Tidak ada</option>
                    </select>
                  ) : row.during}
                </td>
                <td className="checklist-result-detail">{row.result}</td>
                <td>
                  <span className={`checklist-result-status ${row.state}`} aria-live="polite">
                    {row.stateLabel}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="checklist-note">
        Ripple tiga fasa hanya terdeteksi bila seluruh fasa melewati ambang pada siklus yang sama.
        Spektrum harmonisa tersedia di tab Grafik; interpretasi kriteria harmonik tetap manual.
      </p>
    </section>
  );
}

export function ParameterInput({
  label,
  unit,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  unit?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="parameter-row">
      <span className="parameter-label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="parameter-value">
        <input
          type="number"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (Number.isFinite(next)) onChange(Math.max(min, Math.min(max, next)));
          }}
        />
        {unit && <span>{unit}</span>}
      </span>
    </label>
  );
}

