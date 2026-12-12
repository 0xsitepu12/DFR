import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { AnalysisArchivePage } from "./AnalysisArchivePage";
import { AnalysisComparisonPage } from "./AnalysisComparisonPage";
import "./AnalysisPage.css";
import {
  isArchiveFeederName,
  type AnalysisArchiveEntry,
  type AnalysisArchiveFolder,
} from "./analysisArchive";
import type { AnalysisSettings, SettingKey } from "./settings";
import { CAUSE_LABELS } from "./faultTree";
import { formatNumber, formatStationTime } from "./formatters";
import { fileNameOf, folderOf, recordingPathKey, type RecentRecording } from "./recentRecordings";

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

interface RecordingContextMenuState {
  item: RecentRecording;
  left: number;
  top: number;
}

const ARCHIVE_CATEGORIES = [
  "Belum dianalisis",
  ...Object.values(CAUSE_LABELS).sort((left, right) => left.localeCompare(right)),
];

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
  showArchive,
  onToggleArchive,
  showComparison,
  onCompareRecent,
  onExitComparison,
  settings,
  onSettingChange,
  onComparisonBusyChange,
  archiveEntries,
  availableFeeders,
  onMoveArchive,
  onMoveRecentToArchive,
}: {
  recent: RecentRecording[];
  busy: boolean;
  loadingPath: string | null;
  onOpen: () => void;
  onOpenRecent: (path: string) => void;
  onForget: (path: string) => void;
  showArchive: boolean;
  onToggleArchive: () => void;
  showComparison: boolean;
  onCompareRecent: (paths: string[]) => void;
  onExitComparison: () => void;
  settings: AnalysisSettings;
  onSettingChange: (key: SettingKey, value: number) => void;
  onComparisonBusyChange: (busy: boolean) => void;
  archiveEntries: AnalysisArchiveEntry[];
  availableFeeders: string[];
  onMoveArchive: (id: string, folder: AnalysisArchiveFolder) => void;
  onMoveRecentToArchive: (recording: RecentRecording, folder: AnalysisArchiveFolder) => boolean;
}) {
  const [query, setQuery] = useState("");
  const [selectedPath, setSelectedPath] = useState<string | null>(recent[0]?.path ?? null);
  const rows = useRef(new Map<string, HTMLTableRowElement>());
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const moveDialogRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLTableRowElement | null>(null);
  const [recordingContextMenu, setRecordingContextMenu] = useState<RecordingContextMenuState | null>(null);
  const [moveDialogItem, setMoveDialogItem] = useState<RecentRecording | null>(null);
  const [comparisonSelectionMode, setComparisonSelectionMode] = useState(false);
  const [comparisonPaths, setComparisonPaths] = useState<string[]>([]);
  const [moveTarget, setMoveTarget] = useState<AnalysisArchiveFolder>({
    feeder: availableFeeders.find(isArchiveFeederName) ?? "",
    category: "Belum dianalisis",
  });

  useEffect(() => {
    if (!recordingContextMenu) return;
    contextMenuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && contextMenuRef.current?.contains(event.target)) return;
      setRecordingContextMenu(null);
    }
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        setRecordingContextMenu(null);
        if (returnFocusRef.current?.isConnected) returnFocusRef.current.focus();
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [recordingContextMenu]);

  useEffect(() => {
    if (!moveDialogItem) return;
    const feederInput = moveDialogRef.current?.querySelector<HTMLInputElement>("input[list]");
    (feederInput ?? moveDialogRef.current?.querySelector<HTMLSelectElement>("select"))?.focus();
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") closeMoveDialog();
      if (event.key !== "Tab") return;
      const controls = Array.from(
        moveDialogRef.current?.querySelectorAll<HTMLElement>(
          'input:not([disabled]), select:not([disabled]), button:not([disabled])',
        ) ?? [],
      );
      if (controls.length === 0) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [moveDialogItem]);

  const needle = query.trim().toLowerCase();
  const visible = useMemo(
    () => (needle ? recent.filter((item) => matches(item, needle)) : recent),
    [recent, needle],
  );
  const selected = visible.find((item) => item.path === selectedPath) ?? visible[0] ?? null;

  useEffect(() => {
    if (!showArchive) return;
    setComparisonSelectionMode(false);
    setComparisonPaths([]);
  }, [showArchive]);

  useEffect(() => {
    setComparisonPaths((paths) =>
      paths.filter((path) => recent.some((item) => recordingPathKey(item.path) === recordingPathKey(path))),
    );
  }, [recent]);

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

  function showRecordingContextMenu(
    item: RecentRecording,
    target: HTMLTableRowElement,
    x: number,
    y: number,
  ) {
    returnFocusRef.current = target;
    const menuWidth = 250;
    const menuHeight = 48;
    setRecordingContextMenu({
      item,
      left: Math.max(8, Math.min(x, window.innerWidth - menuWidth - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - menuHeight - 8)),
    });
  }

  function onRecordingContextMenu(event: MouseEvent<HTMLTableRowElement>, item: RecentRecording) {
    event.preventDefault();
    select(item.path);
    showRecordingContextMenu(item, event.currentTarget, event.clientX, event.clientY);
  }

  function startMovingRecording(item: RecentRecording) {
    setRecordingContextMenu(null);
    const archivedEntry = archiveEntries.find((entry) =>
      (entry.kind === "analysis" ? entry.report.recording.path : entry.recording.path) === item.path
    );
    setMoveTarget(archivedEntry
      ? { feeder: archivedEntry.folderFeeder, category: archivedEntry.folderCategory }
      : {
        feeder: item.bays?.find(isArchiveFeederName)
          ?? availableFeeders.find(isArchiveFeederName)
          ?? "",
        category: "Belum dianalisis",
      });
    setMoveDialogItem(item);
  }

  function closeMoveDialog() {
    setMoveDialogItem(null);
    if (returnFocusRef.current?.isConnected) returnFocusRef.current.focus();
  }

  function submitMove() {
    if (!moveDialogItem) return;
    if (onMoveRecentToArchive(moveDialogItem, moveTarget)) setMoveDialogItem(null);
  }

  function onComparisonToolbarClick() {
    if (showComparison) {
      onExitComparison();
    } else if (!comparisonSelectionMode) {
      setComparisonSelectionMode(true);
      setComparisonPaths([]);
    } else if (comparisonPaths.length === 2) {
      onCompareRecent(comparisonPaths);
    } else {
      setComparisonSelectionMode(false);
      setComparisonPaths([]);
    }
  }

  function toggleComparisonPath(path: string, checked: boolean) {
    setComparisonPaths((current) => {
      if (!checked) return current.filter((selectedPath) => selectedPath !== path);
      const pathKey = recordingPathKey(path);
      if (current.length >= 2 || current.some((selectedPath) => recordingPathKey(selectedPath) === pathKey)) return current;
      return [...current, path];
    });
  }

  function onListKeyDown(event: KeyboardEvent<HTMLTableSectionElement>) {
    if (comparisonSelectionMode && event.target instanceof HTMLInputElement) return;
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
      if (!comparisonSelectionMode) open(selected);
    } else if (event.key === "Delete") {
      event.preventDefault();
      if (!comparisonSelectionMode) forget(selected);
    } else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      const row = rows.current.get(selected.path);
      if (!row) return;
      event.preventDefault();
      const bounds = row.getBoundingClientRect();
      showRecordingContextMenu(selected, row, bounds.left + 20, bounds.top + 20);
    }
  }

  return (
    <section
      className="start-screen"
      aria-labelledby={showComparison ? "comparison-title" : showArchive ? "archive-title" : "start-title"}
    >
      <div
        className="start-toolbar"
        role="toolbar"
        aria-label={showComparison ? "Perbandingan analisa" : showArchive ? "Arsip analisis" : "Rekaman"}
      >
        <button
          className="button-primary start-toolbar-icon"
          onClick={onOpen}
          disabled={busy}
          aria-label="Buka file DFR"
          title="Buka file DFR (Ctrl+O)"
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path d="M1.5 4.5a1 1 0 0 1 1-1h3L8 5h5.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />
            <path d="M8 10.5v-4m-1.75 1.75L8 6.5l1.75 1.75" />
          </svg>
        </button>
        <button
          className="button-subtle start-toolbar-icon"
          onClick={() => open(selected)}
          disabled={showArchive || showComparison || comparisonSelectionMode || busy || !selected}
          aria-label="Buka rekaman terpilih"
          title="Buka rekaman terpilih (Enter)"
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path d="M3 2.5h7l3 3v8H3z" />
            <path d="M10 2.5v3h3M5 9h3m-1 2 2 2 2-2" />
          </svg>
        </button>
        <button
          className="button-subtle start-toolbar-icon"
          onClick={() => forget(selected)}
          disabled={showArchive || showComparison || comparisonSelectionMode || !selected}
          aria-label="Hapus rekaman dari daftar"
          title="Hapus dari daftar, file tidak dihapus (Del)"
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path d="M3 4.5h10M6 4.5V3h4v1.5m-6.5 0 .5 9h6l.5-9M6.5 7v4m3-4v4" />
          </svg>
        </button>
        <button
          type="button"
          className="button-subtle start-archive-toggle"
          aria-label={showArchive ? "Kembali ke daftar rekaman" : `Buka Analisa OK, ${archiveEntries.length} hasil`}
          aria-pressed={showArchive}
          title={showArchive ? "Kembali ke daftar rekaman" : "Analisa OK"}
          onClick={onToggleArchive}
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path d="M1.5 4.5a1 1 0 0 1 1-1h3L8 5h5.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />
            <path d="m5 9 1.7 1.7L11 6.5" />
          </svg>
        </button>
        <button
          type="button"
          className="button-subtle start-toolbar-icon start-compare-toggle"
          aria-label={
            showComparison
              ? "Kembali memilih file"
              : comparisonSelectionMode
                ? comparisonPaths.length === 2 ? "Bandingkan dua file" : "Batalkan pilih file"
                : "Pilih file untuk dibandingkan"
          }
          aria-pressed={showComparison || comparisonSelectionMode}
          title={
            showComparison
              ? "Kembali memilih file"
              : comparisonSelectionMode
                ? comparisonPaths.length === 2 ? "Bandingkan dua file" : "Batalkan pilih file"
                : "Pilih file untuk dibandingkan"
          }
          onClick={onComparisonToolbarClick}
          disabled={busy || showArchive}
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path d="M1.5 2.5h5v11h-5zM9.5 2.5h5v11h-5z" />
            <path d="M3 5.5h2m-2 2h2m-2 2h2m5-4h2m-2 2h2m-2 2h2" />
          </svg>
        </button>
        <span className="start-toolbar-divider" aria-hidden="true" />
        <label className="start-filter">
          <span>Filter</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Gardu, perangkat, bay, file"
            disabled={showComparison || (showArchive ? archiveEntries.length === 0 : recent.length === 0)}
          />
        </label>
        <span className="start-toolbar-note">
          {showComparison
            ? "Pilih kembali file dari daftar rekaman untuk membandingkan."
            : comparisonSelectionMode
            ? `${comparisonPaths.length}/2 file dipilih · hasil akan dihitung ulang tanpa disimpan ke Analisa OK.`
            : showArchive
            ? "Klik kanan hasil untuk memindahkannya ke folder feeder/kategori."
            : "Carrick / iQ-Plus · .cdf, .cdf.zip · seret file ke jendela untuk membuka"}
        </span>
      </div>

      {showComparison ? (
        <AnalysisComparisonPage
          paths={comparisonPaths}
          settings={settings}
          onSettingChange={onSettingChange}
          onBusyChange={onComparisonBusyChange}
        />
      ) : showArchive ? (
        <AnalysisArchivePage
          entries={archiveEntries}
          availableFeeders={availableFeeders}
          filterText={query}
          onMove={onMoveArchive}
          onOpenRecording={onOpenRecent}
        />
      ) : (
      <div className="start-body">
        <div className="page-title-row">
          <h1 id="start-title">Rekaman DFR</h1>
          <p>
            {comparisonSelectionMode
              ? "Pilih dua rekaman untuk menghitung ulang dan membandingkan analisanya."
              : recent.length === 0
              ? "Buka file DFR untuk memulai analisis"
              : `${recent.length} file terakhir dibuka · klik dua kali atau Enter untuk membuka · klik kanan untuk pindahkan ke Analisa OK · Del untuk menghapus dari daftar`}
          </p>
        </div>

        <div className="start-grid">
          <div className="panel start-list">
            <table className="eng-table start-table" role="grid" aria-labelledby="start-title">
              <colgroup>
                {comparisonSelectionMode && <col className="col-compare-select" />}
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
                  {comparisonSelectionMode && <th scope="col">Pilih</th>}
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
                  const isComparisonSelected = comparisonPaths.some(
                    (path) => recordingPathKey(path) === recordingPathKey(item.path),
                  );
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
                      aria-haspopup="menu"
                      aria-expanded={recordingContextMenu?.item.path === item.path}
                      aria-keyshortcuts="Shift+F10"
                      onClick={() => select(item.path)}
                      onDoubleClick={() => {
                        if (!comparisonSelectionMode) open(item);
                      }}
                      onContextMenu={(event) => onRecordingContextMenu(event, item)}
                    >
                      {comparisonSelectionMode && (
                        <td className="compare-select-cell">
                          <input
                            className="start-compare-checkbox"
                            type="checkbox"
                            checked={isComparisonSelected}
                            disabled={!isComparisonSelected && comparisonPaths.length >= 2}
                            onChange={(event) => toggleComparisonPath(item.path, event.target.checked)}
                            aria-label={`Pilih ${fileNameOf(item.path)} untuk dibandingkan`}
                            title="Pilih file ini untuk dihitung dan dibandingkan"
                          />
                        </td>
                      )}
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
      )}
      {recordingContextMenu && (
        <div
          ref={contextMenuRef}
          className="recent-record-context-menu"
          role="menu"
          aria-label={`Aksi rekaman ${fileNameOf(recordingContextMenu.item.path)}`}
          style={{ left: recordingContextMenu.left, top: recordingContextMenu.top }}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => startMovingRecording(recordingContextMenu.item)}
          >
            Pindahkan ke Analisa OK
          </button>
        </div>
      )}
      {moveDialogItem && (
        <div
          className="recent-record-move-backdrop"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) closeMoveDialog();
          }}
        >
          <div
            ref={moveDialogRef}
            className="recent-record-move-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="recent-record-move-title"
          >
            <h2 id="recent-record-move-title">Pindahkan ke Analisa OK</h2>
            <p>{fileNameOf(moveDialogItem.path)}</p>
            <label>
              Feeder
              <input
                list="recent-record-feeder-options"
                value={moveTarget.feeder}
                onChange={(event) => setMoveTarget((folder) => ({ ...folder, feeder: event.target.value }))}
                placeholder="Pilih atau masukkan feeder"
              />
              <datalist id="recent-record-feeder-options">
                {[...new Set([
                  ...availableFeeders,
                  ...(moveDialogItem.bays ?? []),
                ])]
                  .filter(isArchiveFeederName)
                  .sort((left, right) => left.localeCompare(right))
                  .map((feeder) => <option key={feeder} value={feeder} />)}
              </datalist>
            </label>
            <label>
              Kategori
              <select
                value={moveTarget.category}
                onChange={(event) => setMoveTarget((folder) => ({ ...folder, category: event.target.value }))}
              >
                {ARCHIVE_CATEGORIES.map((category) => (
                  <option key={category} value={category}>{category}</option>
                ))}
              </select>
            </label>
            <div className="recent-record-move-actions">
              <button type="button" className="button-subtle" onClick={closeMoveDialog}>
                Batal
              </button>
              <button
                type="button"
                className="button-primary"
                disabled={!isArchiveFeederName(moveTarget.feeder) || !moveTarget.category.trim()}
                onClick={submitMove}
              >
                Pindahkan
              </button>
            </div>
          </div>
        </div>
      )}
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
