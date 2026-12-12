import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import { CAUSE_LABELS } from "./faultTree";
import {
  analysisArchiveFolders,
  isArchiveFeederName,
  type AnalysisArchiveEntry,
  type AnalysisArchiveFolder,
} from "./analysisArchive";
import { ArchiveReportSummary } from "./ArchiveReportSummary";
import { fileNameOf } from "./recentRecordings";
import "./AnalysisArchivePage.css";

interface AnalysisArchivePageProps {
  entries: AnalysisArchiveEntry[];
  availableFeeders: string[];
  filterText: string;
  onMove: (id: string, folder: AnalysisArchiveFolder) => void;
  onOpenRecording: (path: string) => void;
}

interface ContextMenuState {
  entryId: string;
  left: number;
  top: number;
}

function folderKey(folder: AnalysisArchiveFolder) {
  return JSON.stringify([folder.feeder, folder.category]);
}

function formatSavedAt(value: string) {
  return new Intl.DateTimeFormat("id-ID", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export function AnalysisArchivePage({
  entries,
  availableFeeders,
  filterText,
  onMove,
  onOpenRecording,
}: AnalysisArchivePageProps) {
  const filteredEntries = useMemo(() => {
    const needle = filterText.trim().toLowerCase();
    if (!needle) return entries;
    return entries.filter((entry) => {
      const recording = entry.kind === "analysis" ? entry.report.recording : entry.recording;
      const searchValues = [
        fileNameOf(recording.path),
        recording.stationName,
        recording.deviceName,
        recording.path,
        entry.folderFeeder,
        entry.folderCategory,
      ];
      if (entry.kind === "analysis") {
        searchValues.push(entry.report.analysis.feederName, entry.report.analysis.causeCategory);
      }
      return searchValues.some((value) => value.toLowerCase().includes(needle));
    });
  }, [entries, filterText]);
  const folders = useMemo(() => analysisArchiveFolders(filteredEntries), [filteredEntries]);
  const feederOptions = useMemo(
    () =>
      [...new Set([
        ...availableFeeders,
        ...entries.map((entry) => entry.folderFeeder),
      ])].filter(isArchiveFeederName).sort((left, right) => left.localeCompare(right)),
    [availableFeeders, entries],
  );
  const categoryOptions = useMemo(
    () => [
      "Belum dianalisis",
      ...Object.values(CAUSE_LABELS).sort((left, right) => left.localeCompare(right)),
    ],
    [],
  );
  const menuRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [targetFolder, setTargetFolder] = useState<AnalysisArchiveFolder>({ feeder: "", category: "" });

  useEffect(() => {
    if (!contextMenu) return;
    const feederInput = menuRef.current?.querySelector<HTMLInputElement>("input[list]");
    (feederInput ?? menuRef.current?.querySelector<HTMLSelectElement>("select"))?.focus();
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      setContextMenu(null);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setContextMenu(null);
        if (returnFocusRef.current?.isConnected) returnFocusRef.current.focus();
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [contextMenu]);

  const groups = folders.map((folder) => ({
    ...folder,
    entries: filteredEntries
      .filter(
        (entry) =>
          entry.folderFeeder === folder.feeder && entry.folderCategory === folder.category,
      )
      .sort((left, right) => right.addedAt.localeCompare(left.addedAt)),
  }));
  const contextEntry = contextMenu
    ? entries.find((entry) => entry.id === contextMenu.entryId) ?? null
    : null;

  function showContextMenu(entryId: string, target: HTMLElement, x: number, y: number) {
    returnFocusRef.current = target;
    const entry = entries.find((item) => item.id === entryId);
    if (entry) setTargetFolder({ feeder: entry.folderFeeder, category: entry.folderCategory });
    const menuHeight = 210;
    setContextMenu({
      entryId,
      left: Math.max(8, Math.min(x, window.innerWidth - 280)),
      top: Math.max(8, Math.min(y, window.innerHeight - menuHeight - 8)),
    });
  }

  function onEntryContextMenu(
    event: ReactMouseEvent<HTMLElement>,
    entry: AnalysisArchiveEntry,
  ) {
    event.preventDefault();
    showContextMenu(entry.id, event.currentTarget, event.clientX, event.clientY);
  }

  function onEntryKeyDown(
    event: ReactKeyboardEvent<HTMLElement>,
    entry: AnalysisArchiveEntry,
  ) {
    if (event.key === "Enter" && event.target === event.currentTarget) {
      event.preventDefault();
      onOpenRecording(entry.kind === "analysis" ? entry.report.recording.path : entry.recording.path);
      return;
    }
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    showContextMenu(entry.id, event.currentTarget, bounds.left + 20, bounds.top + 20);
  }

  return (
    <section className="page-content analysis-archive-page">
      <header className="panel analysis-archive-header">
        <div>
          <h1 id="archive-title">Analisa OK</h1>
          <p>
            {filterText.trim()
              ? `${filteredEntries.length} dari ${entries.length} item cocok`
              : `${entries.length} item di arsip`} · klik kanan pada item untuk memindahkannya
            ke folder feeder/kategori lain.
          </p>
        </div>
      </header>

      {entries.length === 0 ? (
        <div className="panel analysis-archive-empty">
          <h2>Belum ada item di Analisa OK</h2>
          <p>Simpan hasil dari Flowchart atau pindahkan rekaman dari daftar depan.</p>
        </div>
      ) : filteredEntries.length === 0 ? (
        <div className="panel analysis-archive-empty">
          <h2>Tidak ada hasil yang cocok</h2>
          <p>Ubah kata pada Filter untuk mencari hasil lain.</p>
        </div>
      ) : (
        <div className="analysis-archive-groups">
          {groups.map((group) => (
            <section
              className="panel analysis-archive-folder"
              key={folderKey(group)}
              aria-label={`Folder ${group.feeder}, ${group.category}`}
            >
              <header className="analysis-archive-folder-heading">
                <h2>
                  {group.feeder} <span>/</span> {group.category}
                </h2>
                <span className="analysis-archive-count">
                  {group.entries.length}
                </span>
              </header>
              <div className="analysis-archive-list">
                {group.entries.map((entry) => {
                  const recording = entry.kind === "analysis" ? entry.report.recording : entry.recording;
                  return (
                    <article
                      className="analysis-archive-entry"
                      key={entry.id}
                      tabIndex={0}
                      aria-label={`${fileNameOf(recording.path)}, Enter untuk membuka, Shift+F10 untuk memindahkan`}
                      aria-haspopup="dialog"
                      aria-expanded={contextMenu?.entryId === entry.id}
                      aria-keyshortcuts="Shift+F10"
                      onContextMenu={(event) => onEntryContextMenu(event, entry)}
                      onKeyDown={(event) => onEntryKeyDown(event, entry)}
                      onDoubleClick={() => onOpenRecording(recording.path)}
                    >
                      <div className="analysis-archive-entry-info">
                        <h3>{fileNameOf(recording.path)}</h3>
                        <p>
                          {recording.stationName} · {recording.deviceName}
                          {entry.kind === "analysis" && ` · Feeder analisis: ${entry.report.analysis.feederName}`}
                        </p>
                        <p>
                          {entry.kind === "analysis"
                            ? `${entry.report.analysis.causeCategory} · skor ${entry.outcomePercent.toLocaleString("id-ID", { maximumFractionDigits: 0 })}% · sampel ${entry.report.analysis.sample.toLocaleString("id-ID")} · ${formatSavedAt(entry.report.approvedAt)}`
                            : `${entry.folderCategory === "Belum dianalisis" ? "Belum dianalisis" : `Folder kategori: ${entry.folderCategory} · belum ada laporan analisis`} · ${formatSavedAt(entry.addedAt)}`}
                        </p>
                        <p className="analysis-archive-source" title={recording.path}>
                          Sumber: {recording.path}
                        </p>
                        <details>
                          <summary>
                            {entry.kind === "analysis" ? "Lihat ringkasan tersimpan" : "Status analisis"}
                          </summary>
                          {entry.kind === "analysis"
                            ? <ArchiveReportSummary report={entry.report} />
                            : <p>Rekaman ini dipindahkan dari daftar depan; belum ada laporan analisis tersimpan.</p>}
                        </details>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {contextMenu && contextEntry && (
        <div
          ref={menuRef}
          className="analysis-archive-context-menu"
          role="dialog"
          aria-label={`Pindahkan ${fileNameOf(contextEntry.kind === "analysis" ? contextEntry.report.recording.path : contextEntry.recording.path)}`}
          style={{ left: contextMenu.left, top: contextMenu.top }}
        >
          <div className="analysis-archive-context-title">Pindahkan ke folder</div>
          <label>
            Feeder
            <input
              list="analysis-archive-feeder-options"
              value={targetFolder.feeder}
              onChange={(event) => setTargetFolder((folder) => ({ ...folder, feeder: event.target.value }))}
              placeholder="Pilih atau masukkan feeder"
            />
            <datalist id="analysis-archive-feeder-options">
              {feederOptions.map((feeder) => <option key={feeder} value={feeder} />)}
            </datalist>
          </label>
          <label>
            Kategori
            <select
              value={targetFolder.category}
              onChange={(event) => setTargetFolder((folder) => ({ ...folder, category: event.target.value }))}
            >
              {categoryOptions.map((category) => <option key={category} value={category}>{category}</option>)}
            </select>
          </label>
          <div className="analysis-archive-context-actions">
            <button type="button" className="button-subtle" onClick={() => setContextMenu(null)}>
              Batal
            </button>
            <button
              type="button"
              className="button-primary"
              disabled={
                !isArchiveFeederName(targetFolder.feeder)
                || (
                  targetFolder.feeder === contextEntry.folderFeeder
                  && targetFolder.category === contextEntry.folderCategory
                )
              }
              onClick={() => {
                onMove(contextEntry.id, targetFolder);
                setContextMenu(null);
              }}
            >
              Pindahkan
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
