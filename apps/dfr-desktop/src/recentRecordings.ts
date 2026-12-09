/**
 * The recordings opened lately, newest first, kept in the webview's local storage so the
 * start screen can reopen them with one click.
 */

export interface RecentRecording {
  path: string;
  stationName: string;
  deviceName: string;
  /** Station-local epoch seconds of the trigger, as the recording stores it. */
  triggerEpochSeconds: number;
  /** When it was last opened, in ms since the epoch. */
  openedAt: number;
  /* Header facts for the list and the detail pane. Optional: entries saved by older versions
     lack them until the file is opened again. */
  lineFrequencyHz?: number;
  sampleRateHz?: number;
  sampleCount?: number;
  analogChannels?: number;
  digitalChannels?: number;
  bays?: string[];
}

const STORAGE_KEY = "dfr.recentRecordings";
const LIMIT = 20;
/** The extensions the open dialog offers, also used to filter dropped files. */
export const RECORDING_EXTENSIONS = ["zip", "cdf"];

function isRecent(value: unknown): value is RecentRecording {
  const item = value as RecentRecording;
  return typeof item?.path === "string"
    && typeof item.stationName === "string"
    && typeof item.deviceName === "string"
    && Number.isFinite(item.triggerEpochSeconds)
    && Number.isFinite(item.openedAt);
}

export function loadRecentRecordings(): RecentRecording[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter(isRecent).slice(0, LIMIT) : [];
  } catch {
    return [];
  }
}

function save(list: RecentRecording[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Storage full or unavailable: the list simply is not remembered.
  }
  return list;
}

export function rememberRecording(list: RecentRecording[], entry: RecentRecording) {
  return save([entry, ...list.filter((item) => item.path !== entry.path)].slice(0, LIMIT));
}

export function forgetRecording(list: RecentRecording[], path: string) {
  return save(list.filter((item) => item.path !== path));
}

export function fileNameOf(path: string) {
  return path.split(/[\\/]/).pop() ?? path;
}

export function recordingPathKey(path: string) {
  const normalized = path
    .replace(/\//g, "\\")
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replace(/^\\\\\?\\/, "")
    .replace(/\\+$/, "");
  return /^[a-z]:\\/i.test(normalized) || normalized.startsWith("\\\\")
    ? normalized.toLocaleLowerCase("en-US")
    : normalized;
}

export function folderOf(path: string) {
  const index = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return index > 0 ? path.slice(0, index) : "";
}

export function isRecordingFile(path: string) {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return RECORDING_EXTENSIONS.includes(extension);
}
