import type { CauseLikelihood } from "./causeLikelihood";
import type { Criteria, LightningActivity } from "./criteria";
import type { CauseKey, FaultTree } from "./faultTree";
import type { AnalysisSettings } from "./settings";
import type { AnalysisSummary } from "./types";
import { recordingPathKey, type RecentRecording } from "./recentRecordings";

export interface AnalysisArchiveReport {
  formatVersion: 1;
  approvedAt: string;
  recording: {
    path: string;
    fileName: string;
    stationName: string;
    deviceName: string;
    lineFrequencyHz: number;
    sampleRateHz: number;
    sampleCount: number;
    triggerSampleIndex: number;
    /** Station-local epoch seconds of the trigger; reports saved before it was kept lack it. */
    triggerEpochSeconds?: number;
  };
  analysis: {
    feederName: string;
    causeCategory: string;
    sample: number;
    sampleTimeSeconds: number;
    durationMarkersMs: { start: number; end: number };
    settings: AnalysisSettings;
    lightningActivity: LightningActivity;
    classification: AnalysisSummary;
    criteria: Criteria;
    flowchart: FaultTree;
    likelihood: CauseLikelihood;
  };
}

export interface ApprovedAnalysisArchiveEntry {
  kind: "analysis";
  id: string;
  folderFeeder: string;
  folderCategory: string;
  addedAt: string;
  outcomePercent: number;
  report: AnalysisArchiveReport;
}

export interface ArchivedRecordingEntry {
  kind: "recording";
  id: string;
  folderFeeder: string;
  folderCategory: string;
  addedAt: string;
  recording: RecentRecording;
}

export type AnalysisArchiveEntry = ApprovedAnalysisArchiveEntry | ArchivedRecordingEntry;

/** A recording kept in Analisa OK, as a row of the recordings list. */
export interface ArchivedRecording extends RecentRecording {
  /** Its folder in Analisa OK: "Feeder / Kategori". */
  archiveFolder: string;
}

/** The recordings in Analisa OK, newest first, each once, so they can be picked for a comparison. */
export function archivedRecordings(entries: AnalysisArchiveEntry[]): ArchivedRecording[] {
  const seen = new Set<string>();
  const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
  return [...entries]
    .sort((left, right) => Date.parse(right.addedAt) - Date.parse(left.addedAt))
    .flatMap((entry) => {
      const recording: RecentRecording = entry.kind === "recording"
        ? entry.recording
        : {
          path: entry.report.recording.path,
          stationName: entry.report.recording.stationName,
          deviceName: entry.report.recording.deviceName,
          triggerEpochSeconds: number(entry.report.recording.triggerEpochSeconds) ?? Number.NaN,
          openedAt: Date.parse(entry.addedAt),
          lineFrequencyHz: number(entry.report.recording.lineFrequencyHz),
          sampleRateHz: number(entry.report.recording.sampleRateHz),
          sampleCount: number(entry.report.recording.sampleCount),
          bays: [entry.report.analysis.feederName],
        };
      const key = recordingPathKey(recording.path);
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ ...recording, archiveFolder: `${entry.folderFeeder} / ${entry.folderCategory}` }];
    });
}

export interface AnalysisArchiveFolder {
  feeder: string;
  category: string;
}

export function isArchiveFeederName(value: string) {
  const feeder = value.trim();
  return feeder.length > 0 && feeder.toLowerCase() !== "belum dipilih";
}

const STORAGE_KEY = "dfr.approvedAnalyses";

function validatedFolder(folder: AnalysisArchiveFolder): AnalysisArchiveFolder {
  const normalized = { feeder: folder.feeder.trim(), category: folder.category.trim() };
  if (!isArchiveFeederName(normalized.feeder) || !normalized.category) {
    throw new Error("Masukkan feeder dan pilih kategori tujuan.");
  }
  return normalized;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isRecentRecording(value: unknown): value is RecentRecording {
  return isObject(value)
    && typeof value.path === "string"
    && typeof value.stationName === "string"
    && typeof value.deviceName === "string"
    && typeof value.triggerEpochSeconds === "number"
    && Number.isFinite(value.triggerEpochSeconds)
    && typeof value.openedAt === "number"
    && Number.isFinite(value.openedAt)
    && (value.bays === undefined
      || (Array.isArray(value.bays) && value.bays.every((bay) => typeof bay === "string")));
}

function isAnalysisReport(value: unknown): value is AnalysisArchiveReport {
  if (!isObject(value) || !isObject(value.recording) || !isObject(value.analysis)) return false;
  const report = value;
  if (!isObject(report.recording) || !isObject(report.analysis)) return false;
  const recording = report.recording;
  const analysis = report.analysis;
  return report.formatVersion === 1
    && typeof report.approvedAt === "string"
    && typeof recording.path === "string"
    && typeof recording.fileName === "string"
    && typeof recording.stationName === "string"
    && typeof recording.deviceName === "string"
    && typeof analysis.feederName === "string"
    && typeof analysis.causeCategory === "string"
    && typeof analysis.sample === "number"
    && typeof analysis.sampleTimeSeconds === "number";
}

function normalizeArchiveEntry(value: unknown): AnalysisArchiveEntry | null {
  if (!isObject(value)
    || typeof value.id !== "string"
    || typeof value.folderFeeder !== "string"
    || typeof value.folderCategory !== "string") {
    return null;
  }
  if (value.kind === "recording"
    && typeof value.addedAt === "string"
    && isRecentRecording(value.recording)) {
    return {
      kind: "recording",
      id: value.id,
      folderFeeder: value.folderFeeder,
      folderCategory: value.folderCategory,
      addedAt: value.addedAt,
      recording: value.recording,
    };
  }
  if ((value.kind === "analysis" || value.kind === undefined)
    && typeof value.outcomePercent === "number"
    && Number.isFinite(value.outcomePercent)
    && isAnalysisReport(value.report)) {
    return {
      kind: "analysis",
      id: value.id,
      folderFeeder: value.folderFeeder,
      folderCategory: value.folderCategory,
      addedAt: typeof value.addedAt === "string" ? value.addedAt : value.report.approvedAt,
      outcomePercent: value.outcomePercent,
      report: value.report,
    };
  }
  return null;
}

export function loadAnalysisArchive(): AnalysisArchiveEntry[] {
  let serialized: string | null;
  try {
    serialized = localStorage.getItem(STORAGE_KEY);
  } catch (reason) {
    throw new Error(`Gagal membaca arsip Analisa OK: ${String(reason)}`);
  }
  if (serialized === null) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch (reason) {
    throw new Error(`Data arsip Analisa OK tidak dapat dibaca: ${String(reason)}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error("Struktur arsip Analisa OK tidak valid; data tidak diubah.");
  }
  const entries: AnalysisArchiveEntry[] = [];
  for (const value of parsed) {
    const entry = normalizeArchiveEntry(value);
    if (!entry) throw new Error("Struktur arsip Analisa OK tidak valid; data tidak diubah.");
    entries.push(entry);
  }
  return entries;
}

function persist(entries: AnalysisArchiveEntry[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch (reason) {
    throw new Error(`Gagal menyimpan arsip Analisa OK: ${String(reason)}`);
  }
}

export function addAnalysisToArchive(entry: AnalysisArchiveEntry) {
  const entries = loadAnalysisArchive();
  const sourcePath = entry.kind === "analysis" ? entry.report.recording.path : entry.recording.path;
  const updated = [
    entry,
    ...entries.filter((item) =>
      item.id !== entry.id
      && !(item.kind === "recording" && item.recording.path === sourcePath)
    ),
  ];
  persist(updated);
  return updated;
}

export function archiveRecentRecording(
  recording: RecentRecording,
  folder: AnalysisArchiveFolder,
): AnalysisArchiveEntry[] {
  const destination = validatedFolder(folder);
  const entries = loadAnalysisArchive();
  const matchingIds = new Set(
    entries
      .filter((entry) =>
        (entry.kind === "analysis" ? entry.report.recording.path : entry.recording.path) === recording.path
      )
      .map((entry) => entry.id),
  );
  const updated = matchingIds.size > 0
    ? entries.map((entry) =>
      matchingIds.has(entry.id)
        ? { ...entry, folderFeeder: destination.feeder, folderCategory: destination.category }
        : entry
    )
    : [{
      kind: "recording" as const,
      id: newAnalysisArchiveEntryId(),
      folderFeeder: destination.feeder,
      folderCategory: destination.category,
      addedAt: new Date().toISOString(),
      recording,
    }, ...entries];
  persist(updated);
  return updated;
}

export function moveArchiveEntryInArchive(
  id: string,
  folder: AnalysisArchiveFolder,
): AnalysisArchiveEntry[] {
  const destination = validatedFolder(folder);
  const entries = loadAnalysisArchive();
  if (!entries.some((entry) => entry.id === id)) {
    throw new Error("Hasil analisis yang akan dipindahkan tidak ditemukan.");
  }
  const updated = entries.map((entry) =>
    entry.id === id
      ? { ...entry, folderFeeder: destination.feeder, folderCategory: destination.category }
      : entry
  );
  persist(updated);
  return updated;
}

export function analysisArchiveFolders(entries: AnalysisArchiveEntry[]): AnalysisArchiveFolder[] {
  const folders = new Map<string, AnalysisArchiveFolder>();
  for (const entry of entries) {
    const folder = { feeder: entry.folderFeeder, category: entry.folderCategory };
    folders.set(JSON.stringify([folder.feeder, folder.category]), folder);
  }
  return [...folders.values()].sort(
    (left, right) =>
      left.feeder.localeCompare(right.feeder) || left.category.localeCompare(right.category),
  );
}

export function newAnalysisArchiveEntryId(outcome?: CauseKey) {
  const suffix = outcome ? `${outcome}-` : "";
  return `${Date.now()}-${suffix}${Math.random().toString(36).slice(2, 9)}`;
}
