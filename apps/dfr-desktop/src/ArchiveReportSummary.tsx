import type { AnalysisArchiveReport } from "./analysisArchive";
import { formatLikelihood } from "./causeLikelihood";
import { DECISIONS, SETTING_ORDER, stateTag } from "./AnalysisPage";
import type { Criterion, LightningActivity } from "./criteria";
import { stateAlongPath } from "./faultTree";
import { formatMsFromTrigger, formatNumber } from "./formatters";
import { SETTING_FIELDS } from "./settings";

const LIGHTNING_LABELS: Record<LightningActivity, string> = {
  unset: "Belum diisi",
  yes: "Ya",
  no: "Tidak",
};

/** A saved analysis, laid out the way the Analisis tab showed it when it was approved. */
export function ArchiveReportSummary({ report }: { report: AnalysisArchiveReport }) {
  const { recording, analysis } = report;
  const { classification, criteria, flowchart, likelihood, settings } = analysis;
  const triggerMs = (recording.triggerSampleIndex / recording.sampleRateHz) * 1000;
  const location = classification.location;
  const k0 = location?.residualCompensation ?? null;

  const facts: [string, string][] = [
    ["Jenis gangguan", classification.faultType],
    ["Fasa terganggu", classification.faultedCurrentChannel ?? "—"],
    [
      "Lokasi",
      location
        ? [
            `${formatNumber(location.distanceKm, 2)} km`,
            `${formatNumber(location.percentOfLine, 1)}% saluran`,
            location.outsideLine ? "di luar saluran" : null,
            k0 === null ? null : `k0 ${formatNumber(k0, 2)}`,
          ].filter(Boolean).join(" · ")
        : classification.locationMessage ?? "—",
    ],
    [
      "Penanda",
      `${formatMsFromTrigger(analysis.durationMarkersMs.start - triggerMs)} s/d ${formatMsFromTrigger(analysis.durationMarkersMs.end - triggerMs)}`,
    ],
    ["Petir", LIGHTNING_LABELS[analysis.lightningActivity] ?? "—"],
    [
      "Parameter",
      SETTING_ORDER.flatMap((key) => {
        const value = settings[key];
        if (typeof value !== "number") return [];
        const field = SETTING_FIELDS[key];
        return [`${field.label} ${formatNumber(value, 2)} ${field.unit}`];
      }).join(" · "),
    ],
  ];

  return (
    <div className="archive-report">
      <section className="archive-report-block">
        <h4>Hasil</h4>
        <dl className="archive-report-facts">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="archive-report-block">
        <h4>Kriteria flowchart</h4>
        <table className="archive-report-table">
          <thead>
            <tr>
              <th scope="col">Kriteria</th>
              <th scope="col">Nilai terukur</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {DECISIONS.map(({ key, title, parts }) => {
              const tag = stateTag(stateAlongPath(flowchart.reach?.[key] ?? "met", flowchart.decisions?.[key] ?? "unknown"));
              // Reports saved before a criterion existed simply leave it out.
              const measured = parts(criteria).filter((part): part is Criterion => Boolean(part));
              return (
                <tr key={key}>
                  <th scope="row">{title}</th>
                  <td>{measured.map((part) => part.measured).join(" · ") || "—"}</td>
                  <td><span className={`eng-tag ${tag.className}`}>{tag.label}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section className="archive-report-block">
        <h4>Kemungkinan penyebab</h4>
        <ol className="archive-report-causes">
          {(likelihood.ranked ?? []).map((cause) => {
            const active = flowchart.activeOutcome === cause.key;
            return (
              <li key={cause.key} data-active={active || undefined}>
                <span>{cause.label}</span>
                <span className="archive-report-bar" aria-hidden="true">
                  <i style={{ width: `${Math.max(0, Math.min(100, cause.percent))}%` }} />
                </span>
                <strong>{formatLikelihood(cause.percent)}</strong>
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
