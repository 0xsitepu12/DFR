import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import "./AnalysisPage.css";
import { formatNumber, formatStationTime } from "./formatters";
import { fileNameOf, folderOf, type RecentRecording } from "./recentRecordings";

/** "Hari ini 14.05", "Kemarin 09.30" or "02/12/2026": when a recording was last opened. */
function formatOpenedAt(openedAt: number, now = new Date()) {
  const opened = new Date(openedAt);
  const time = opened.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
  const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(opened)) / 86_400_000);
  if (days === 0) return `Hari ini ${time}`;
  if (days === 1) return `Kemarin ${time}`;
  return opened.toLocaleDateString("id-ID", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function durationSeconds(item: RecentRecording) {
  if (!item.sampleRateHz || !item.sampleCount) return null;
  return Math.max(0, item.sampleCount - 1) / item.sampleRateHz;
}

function withUnit(value: number | null | undefined, unit: string, digits = 2) {
  return value === null || value === undefined || !Number.isFinite(value) ? "—" : `${formatNumber(value, digits)} ${unit}`;
}

function matches(item: RecentRecording, needle: string) {
  return [fileNameOf(item.path), item.stationName, item.deviceName, ...(item.bays ?? [])]
    .some((text) => text.toLowerCase().includes(needle));
}

/**
 * What the app shows before a recording is open: a toolbar, the recordings opened lately as a
 * list to work through with mouse or keyboard, and the header facts of the selected one.
 */
export function StartScreen({
  recent,
  busy,
  loadingPath,
  onOpen,
  onOpenRecent,
  onForget,
}: {
  recent: RecentRecording[];
  busy: boolean;
  loadingPath: string | null;
  onOpen: () => void;
  onOpenRecent: (path: string) => void;
  onForget: (path: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [selectedPath, setSelectedPath] = useState<string | null>(recent[0]?.path ?? null);
  const rows = useRef(new Map<string, HTMLTableRowElement>());

  const needle = query.trim().toLowerCase();
  const visible = useMemo(
    () => (needle ? recent.filter((item) => matches(item, needle)) : recent),
    [recent, needle],
  );
  const selected = visible.find((item) => item.path === selectedPath) ?? visible[0] ?? null;

  function select(path: string, focus = false) {
    setSelectedPath(path);
    if (focus) rows.current.get(path)?.focus();
  }

  function open(item: RecentRecording | null) {
    if (item && !busy) onOpenRecent(item.path);
  }

  function forget(item: RecentRecording | null) {
    if (!item) return;
    const index = visible.indexOf(item);
    const neighbour = visible[index + 1] ?? visible[index - 1];
    setSelectedPath(neighbour?.path ?? null);
    onForget(item.path);
  }

  function onListKeyDown(event: KeyboardEvent<HTMLTableSectionElement>) {
    if (!selected) return;
    const index = visible.indexOf(selected);
    const steps: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 };
    const step = steps[event.key];
    if (step !== undefined) {
      event.preventDefault();
      select(visible[Math.min(visible.length - 1, Math.max(0, index + step))].path, true);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      select(visible[event.key === "Home" ? 0 : visible.length - 1].path, true);
    } else if (event.key === "Enter") {
      event.preventDefault();
      open(selected);
    } else if (event.key === "Delete") {
      event.preventDefault();
      forget(selected);
    }
  }

  return (
    <section className="start-screen" aria-labelledby="start-title">
      <div className="start-toolbar" role="toolbar" aria-label="Rekaman">
        <button className="button-primary tabbar-button" onClick={onOpen} disabled={busy} title="Buka file DFR (Ctrl+O)">
          Buka file…
        </button>
        <button
          className="button-subtle tabbar-button"
          onClick={() => open(selected)}
          disabled={busy || !selected}
          title="Buka rekaman terpilih (Enter)"
        >
          Buka terpilih
        </button>
        <button
          className="button-subtle tabbar-button"
          onClick={() => forget(selected)}
          disabled={!selected}
          title="Hapus dari daftar, file tidak dihapus (Del)"
        >
          Hapus dari daftar
        </button>
        <span className="start-toolbar-divider" aria-hidden="true" />
        <label className="start-filter">
          <span>Saring</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Gardu, perangkat, bay, file"
            disabled={recent.length === 0}
          />
        </label>
        <span className="start-toolbar-note">Carrick / iQ-Plus · .cdf, .cdf.zip · seret file ke jendela untuk membuka</span>
      </div>

      <div className="start-body">
        <div className="page-title-row">
          <h1 id="start-title">Rekaman DFR</h1>
          <p>
            {recent.length === 0
              ? "Buka file DFR untuk memulai analisis"
              : `${recent.length} file terakhir dibuka · klik dua kali atau Enter untuk membuka · Del untuk menghapus dari daftar`}
          </p>
        </div>

        <div className="start-grid">
          <div className="panel start-list">
            <table className="eng-table start-table" role="grid" aria-labelledby="start-title">
              <colgroup>
                <col className="col-trigger" />
                <col className="col-station" />
                <col className="col-device" />
                <col className="col-bays" />
                <col className="col-rate" />
                <col className="col-duration" />
                <col className="col-file" />
                <col className="col-opened" />
              </colgroup>
              <thead>
                <tr>
                  <th>Trigger</th>
                  <th>Gardu</th>
                  <th>Perangkat</th>
                  <th>Bay</th>
                  <th className="num">Sampling</th>
                  <th className="num">Durasi</th>
                  <th>File</th>
                  <th>Dibuka</th>
                </tr>
              </thead>
              <tbody onKeyDown={onListKeyDown}>
                {visible.map((item) => {
                  const isSelected = item === selected;
                  const bays = item.bays?.join(", ") ?? "—";
                  return (
                    <tr
                      key={item.path}
                      ref={(row) => {
                        if (row) rows.current.set(item.path, row);
                        else rows.current.delete(item.path);
                      }}
                      tabIndex={isSelected ? 0 : -1}
                      aria-selected={isSelected}
                      aria-busy={loadingPath === item.path || undefined}
                      onClick={() => select(item.path)}
                      onDoubleClick={() => open(item)}
                    >
                      <td>{formatStationTime(item.triggerEpochSeconds, true)}</td>
                      <td title={item.stationName}>{item.stationName}</td>
                      <td title={item.deviceName}>{item.deviceName}</td>
                      <td title={bays}>{bays}</td>
                      <td className="num">{withUnit(item.sampleRateHz, "Hz", 0)}</td>
                      <td className="num">{withUnit(durationSeconds(item), "s")}</td>
                      <td title={item.path}>{fileNameOf(item.path)}</td>
                      <td>{loadingPath === item.path ? "Memuat…" : formatOpenedAt(item.openedAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {visible.length === 0 && (
              <p className="eng-empty">
                {recent.length === 0
                  ? "Belum ada rekaman. Tekan Ctrl+O atau seret file .cdf / .cdf.zip ke jendela."
                  : `Tidak ada rekaman yang cocok dengan “${query.trim()}”.`}
              </p>
            )}
          </div>

          <aside className="panel eng-section start-detail" aria-label="Detail rekaman">
            <header className="eng-section-header">
              <h2 className="eng-section-title">Detail rekaman</h2>
            </header>
            {selected ? <RecordingDetail item={selected} /> : <p className="eng-empty">Pilih rekaman di daftar.</p>}
          </aside>
        </div>
      </div>
    </section>
  );
}

function RecordingDetail({ item }: { item: RecentRecording }) {
  const samplesPerCycle = item.sampleRateHz && item.lineFrequencyHz ? item.sampleRateHz / item.lineFrequencyHz : null;
  const hasHeader = item.sampleRateHz !== undefined;
  return (
    <dl className="start-detail-list">
      <dt>File</dt>
      <dd className="strong">{fileNameOf(item.path)}</dd>
      <dt>Folder</dt>
      <dd className="path">{folderOf(item.path) || "—"}</dd>
      <dt>Gardu</dt>
      <dd>{item.stationName}</dd>
      <dt>Perangkat</dt>
      <dd>{item.deviceName}</dd>
      <dt>Trigger</dt>
      <dd>{formatStationTime(item.triggerEpochSeconds, true)}</dd>
      <dt>Frekuensi</dt>
      <dd>{withUnit(item.lineFrequencyHz, "Hz")}</dd>
      <dt>Sampling</dt>
      <dd>
        {withUnit(item.sampleRateHz, "Hz", 0)}
        {samplesPerCycle !== null && ` · ${formatNumber(samplesPerCycle, 0)} sampel/siklus`}
      </dd>
      <dt>Panjang</dt>
      <dd>
        {withUnit(durationSeconds(item), "s")}
        {item.sampleCount !== undefined && ` · ${formatNumber(item.sampleCount, 0)} sampel`}
      </dd>
      <dt>Kanal</dt>
      <dd>
        {item.analogChannels === undefined ? "—" : `${item.analogChannels} analog · ${item.digitalChannels ?? 0} digital`}
      </dd>
      <dt>Bay</dt>
      <dd>
        {item.bays?.length ? (
          <ul className="start-detail-bays">
            {item.bays.map((bay) => <li key={bay}>{bay}</li>)}
          </ul>
        ) : "—"}
      </dd>
      <dt>Dibuka</dt>
      <dd>{formatOpenedAt(item.openedAt)}</dd>
      {!hasHeader && <dd className="start-detail-note">Buka rekaman ini sekali lagi untuk melengkapi detailnya.</dd>}
    </dl>
  );
}
