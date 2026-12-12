import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { AnalysisFlowchart } from "./AnalysisFlowchart";
import { AnalysisPage } from "./AnalysisPage";
import { withRecording } from "./backendRecording";
import {
  addAnalysisToArchive,
  archiveRecentRecording,
  loadAnalysisArchive,
  moveArchiveEntryInArchive,
  newAnalysisArchiveEntryId,
  type AnalysisArchiveEntry,
  type AnalysisArchiveFolder,
  type AnalysisArchiveReport,
} from "./analysisArchive";
import { causeLikelihood } from "./causeLikelihood";
import { evaluateCriteria, type LightningActivity } from "./criteria";
import { CAUSE_LABELS, evaluateFaultTree } from "./faultTree";
import { JournalPage } from "./JournalPage";
import {
  clampSetting,
  DEFAULT_SETTINGS,
  groundThresholdAmps,
  type AnalysisSettings,
  type SettingKey,
} from "./settings";
import {
  fileNameOf,
  forgetRecording,
  isRecordingFile,
  loadRecentRecordings,
  RECORDING_EXTENSIONS,
  rememberRecording,
  type RecentRecording,
} from "./recentRecordings";
import { SplashScreen } from "./SplashScreen";
import { StartScreen } from "./StartScreen";
import { useInvoke } from "./useInvoke";
import type { DurationMarkers, MarkerIndex, TimeBounds } from "./WaveformChart";
import { WaveformPage, WaveformToolbar } from "./WaveformPage";
import type {
  AnalysisSummary,
  ChecklistMetrics,
  DigitalSignal,
  HarmonicSpectrum,
  RecordSummary,
  WaveSeries,
} from "./types";
import "./App.css";

type ActiveTab = "waveform" | "analysis" | "flowchart" | "journal";

const TABS: { id: ActiveTab; symbol: string; label: string }[] = [
  { id: "waveform", symbol: "⌁", label: "Grafik" },
  { id: "analysis", symbol: "▤", label: "Analisis" },
  { id: "flowchart", symbol: "◇", label: "Alur analisis" },
  { id: "journal", symbol: "¶", label: "Jurnal" },
];

/** Default duration markers: ±50 ms around the trigger. */
const DEFAULT_MARKER_HALF_WIDTH_MS = 50;
/** Debounce for the analysis call while the sample slider or parameters move. */
const ANALYSIS_DEBOUNCE_MS = 100;
const APP_TITLE = "DFR Analisis";
/** The Grafik tab zooms in no further than this many cycles. */
const MIN_WAVEFORM_ZOOM_CYCLES = 2;

function App() {
  const [record, setRecord] = useState<RecordSummary | null>(null);
  const [recordPath, setRecordPath] = useState<string | null>(null);
  const [recent, setRecent] = useState(loadRecentRecordings);
  /** The file being read, so the start screen can show which row is loading. */
  const [loadingPath, setLoadingPath] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [selectedFeeder, setSelectedFeeder] = useState("");
  const [activeTab, setActiveTab] = useState<ActiveTab>("waveform");
  const [showArchive, setShowArchive] = useState(false);
  const [showComparison, setShowComparison] = useState(false);
  /** Where the open recording came from, so closing it goes back there. */
  const [openedFrom, setOpenedFrom] = useState<"list" | "archive">("list");
  const [archiveEntries, setArchiveEntries] = useState<AnalysisArchiveEntry[]>([]);
  const [sample, setSample] = useState(0);
  const [settings, setSettings] = useState<AnalysisSettings>(DEFAULT_SETTINGS);
  const [lightningActivity, setLightningActivity] = useState<LightningActivity>("unset");
  const [timeBounds, setTimeBounds] = useState<TimeBounds>(null);
  const [durationMarkers, setDurationMarkers] = useState<DurationMarkers>([0, 0]);
  /** A file is being opened. */
  const [busy, setBusy] = useState(false);
  /** The comparison page is measuring its recordings; opening a file waits for it. */
  const [comparisonBusy, setComparisonBusy] = useState(false);
  const [archiveNotice, setArchiveNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    try {
      setArchiveEntries(loadAnalysisArchive());
    } catch (reason) {
      setError(String(reason));
    }
  }, []);

  const feeder = record?.feeders.find((item) => item.name === selectedFeeder) ?? null;
  const feederName = feeder?.name ?? null;
  const archiveFeeders = useMemo(
    () =>
      [...new Set([
        ...archiveEntries.map((entry) => entry.folderFeeder),
        ...recent.flatMap((item) => item.bays ?? []),
        ...(record?.feeders.map((item) => item.name) ?? []),
      ])].sort((left, right) => left.localeCompare(right)),
    [archiveEntries, recent, record],
  );
  const eventRange = record && feederName
    ? {
      feederName,
      eventStartSample: Math.round(durationMarkers[0] * record.sampleRateHz / 1000),
      eventEndSample: Math.round(durationMarkers[1] * record.sampleRateHz / 1000),
    }
    : null;

  const waveforms = useInvoke<WaveSeries[]>(
    "get_waveforms",
    feederName ? { feederName } : null,
    { resetKey: record },
  );
  const digital = useInvoke<DigitalSignal[]>("get_digital_signals", record ? {} : null, { resetKey: record });
  const metrics = useInvoke<ChecklistMetrics>("measure_checklist_signals", eventRange, { resetKey: record });
  const harmonics = useInvoke<HarmonicSpectrum>("measure_harmonics", eventRange, { resetKey: record });
  const analysis = useInvoke<AnalysisSummary>(
    "analyze_record",
    feederName
      ? {
        request: {
          feederName,
          sample,
          lineLengthKm: settings.lineLengthKm,
          x1OhmPerKm: settings.x1OhmPerKm,
          x0OhmPerKm: settings.x0OhmPerKm,
          nominalCurrentAmps: settings.nominalCurrentAmps,
          phaseRatio: settings.phaseRatio,
          groundRatio: settings.groundRatio,
          eventStartSample: eventRange?.eventStartSample ?? 0,
          eventEndSample: eventRange?.eventEndSample ?? 0,
        },
      }
      : null,
    { delayMs: ANALYSIS_DEBOUNCE_MS, resetKey: record },
  );

  // Failures of the background calls surface in the same banner as file errors.
  useEffect(() => {
    const message = waveforms.error || analysis.error;
    if (message) setError(message);
  }, [analysis.error, waveforms.error]);

  const animalCriteriaMet = analysis.data?.animalCriteriaMet ?? null;
  const criteria = useMemo(
    () =>
      evaluateCriteria(metrics.data, {
        changeThresholdPercent: settings.changeThresholdPercent,
        rippleThresholdPercent: settings.rippleThresholdPercent,
        nominalCurrentAmps: settings.nominalCurrentAmps,
        groundThresholdAmps: groundThresholdAmps(settings),
        sampleRateHz: record?.sampleRateHz ?? 1,
        lineFrequencyHz: record?.lineFrequencyHz ?? 50,
        triggerSampleIndex: record?.triggerSampleIndex ?? 0,
        lightningActivity,
        animalCriteriaMet,
      }),
    [animalCriteriaMet, lightningActivity, metrics.data, record, settings],
  );
  const tree = useMemo(() => evaluateFaultTree(criteria), [criteria]);
  const likelihood = useMemo(
    () =>
      record
        ? causeLikelihood({
          metrics: metrics.data,
          animalCriteriaMet,
          lightningActivity,
          changeThresholdPercent: settings.changeThresholdPercent,
          rippleThresholdPercent: settings.rippleThresholdPercent,
          nominalCurrentAmps: settings.nominalCurrentAmps,
          groundThresholdAmps: groundThresholdAmps(settings),
          sampleRateHz: record.sampleRateHz,
          lineFrequencyHz: record.lineFrequencyHz,
          triggerSampleIndex: record.triggerSampleIndex,
        })
        : null,
    [animalCriteriaMet, lightningActivity, metrics.data, record, settings],
  );

  function updateSetting(key: SettingKey, value: number) {
    setSettings((previous) => ({ ...previous, [key]: clampSetting(key, value) }));
  }

  function selectFeeder(name: string) {
    setSelectedFeeder(name);
    setTimeBounds(null);
  }

  function moveDurationMarker(index: MarkerIndex, value: number) {
    setDurationMarkers((previous) =>
      index === 0
        ? [Math.min(value, previous[1]), previous[1]]
        : [previous[0], Math.max(value, previous[0])],
    );
  }

  function updateTimeBounds(bounds: [number, number]) {
    if (Number.isFinite(bounds[0]) && Number.isFinite(bounds[1])) setTimeBounds(bounds);
  }

  const fullTimeMs = record ? ((record.sampleCount - 1) / record.sampleRateHz) * 1000 : 0;
  const minZoomSpanMs = record ? Math.min(fullTimeMs, (MIN_WAVEFORM_ZOOM_CYCLES * 1000) / record.lineFrequencyHz) : 0;
  const visibleSpanMs = timeBounds ? timeBounds[1] - timeBounds[0] : fullTimeMs;

  function zoomAll(factor: number) {
    const [min, max] = timeBounds ?? [0, fullTimeMs];
    const center = (min + max) / 2;
    const nextSpan = Math.min(fullTimeMs, Math.max(minZoomSpanMs, (max - min) * factor));
    if (nextSpan >= fullTimeMs - 1e-6) {
      setTimeBounds(null);
      return;
    }
    // Near an end the window slides inward instead of shrinking.
    const start = Math.min(Math.max(0, center - nextSpan / 2), fullTimeMs - nextSpan);
    setTimeBounds([start, start + nextSpan]);
  }

  async function openRecording() {
    const path = await open({
      multiple: false,
      filters: [{ name: "Rekaman DFR", extensions: RECORDING_EXTENSIONS }],
    });
    if (typeof path === "string") await loadRecording(path);
  }

  async function loadRecording(path: string, from: "list" | "archive" = "list") {
    if (busyRef.current) return;
    if (!isRecordingFile(path)) {
      setError(`Format tidak didukung: ${fileNameOf(path)}. Buka file .cdf atau .zip.`);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setLoadingPath(path);
    setError("");
    setArchiveNotice("");
    setTimeBounds(null);
    // Leaving the comparison drops its waiting measurements before this file loads.
    setShowComparison(false);
    try {
      const summary = await withRecording(() => invoke<RecordSummary>("load_record", { path }));
      const durationMs = Math.max(0, (summary.sampleCount - 1) / summary.sampleRateHz * 1000);
      const triggerMs = summary.triggerSampleIndex / summary.sampleRateHz * 1000;
      setDurationMarkers([
        Math.max(0, triggerMs - DEFAULT_MARKER_HALF_WIDTH_MS),
        Math.min(durationMs, triggerMs + DEFAULT_MARKER_HALF_WIDTH_MS),
      ]);
      setRecord(summary);
      setActiveTab("waveform");
      setShowArchive(false);
      setOpenedFrom(from);
      setSelectedFeeder(summary.feeders[0]?.name ?? "");
      setSample(summary.triggerSampleIndex);
      setLightningActivity("unset");
      setRecordPath(path);
      setRecent((previous) => rememberRecording(previous, {
        path,
        stationName: summary.stationName,
        deviceName: summary.deviceName,
        triggerEpochSeconds: summary.startEpochSecondsLocal + summary.triggerSampleIndex / summary.sampleRateHz,
        openedAt: Date.now(),
        lineFrequencyHz: summary.lineFrequencyHz,
        sampleRateHz: summary.sampleRateHz,
        sampleCount: summary.sampleCount,
        analogChannels: summary.channels.filter((channel) => !channel.digital).length,
        digitalChannels: summary.channels.filter((channel) => channel.digital).length,
        bays: summary.feeders.map((feeder) => feeder.name),
      }));
    } catch (reason) {
      setError(`${fileNameOf(path)}: ${String(reason)}`);
    } finally {
      setBusy(false);
      setLoadingPath(null);
    }
  }

  function closeRecording() {
    setRecord(null);
    setRecordPath(null);
    setSelectedFeeder("");
    setActiveTab("waveform");
    // Back to where the recording was opened from: the list or Analisa OK.
    setShowArchive(openedFrom === "archive");
    setShowComparison(false);
    setTimeBounds(null);
    setError("");
    setArchiveNotice("");
  }

  function saveApprovedAnalysis() {
    if (!record || !recordPath || !metrics.data || !analysis.data || !likelihood || !tree.activeOutcome) {
      setError("Hasil analisis belum lengkap untuk disimpan.");
      return;
    }

    setError("");
    setArchiveNotice("");
    const approvedAt = new Date().toISOString();
    const causeCategory = CAUSE_LABELS[tree.activeOutcome];
    try {
      const report: AnalysisArchiveReport = {
        formatVersion: 1,
        approvedAt,
        recording: {
          path: recordPath,
          fileName: fileNameOf(recordPath),
          stationName: record.stationName,
          deviceName: record.deviceName,
          lineFrequencyHz: record.lineFrequencyHz,
          sampleRateHz: record.sampleRateHz,
          sampleCount: record.sampleCount,
          triggerSampleIndex: record.triggerSampleIndex,
          triggerEpochSeconds: record.startEpochSecondsLocal + record.triggerSampleIndex / record.sampleRateHz,
        },
        analysis: {
          feederName: selectedFeeder,
          causeCategory,
          sample,
          sampleTimeSeconds: sample / record.sampleRateHz,
          durationMarkersMs: { start: durationMarkers[0], end: durationMarkers[1] },
          settings,
          lightningActivity,
          classification: analysis.data,
          criteria,
          flowchart: tree,
          likelihood,
        },
      };
      const entry: AnalysisArchiveEntry = {
        kind: "analysis",
        id: newAnalysisArchiveEntryId(tree.activeOutcome),
        folderFeeder: selectedFeeder,
        folderCategory: causeCategory,
        addedAt: approvedAt,
        outcomePercent: likelihood.percent[tree.activeOutcome],
        report,
      };
      setArchiveEntries(addAnalysisToArchive(entry));
      setArchiveNotice(`Hasil disimpan di Analisa OK / ${selectedFeeder} / ${causeCategory}.`);
    } catch (reason) {
      setError(`Gagal menyimpan analisis: ${String(reason)}`);
    }
  }

  function moveArchivedAnalysis(id: string, folder: AnalysisArchiveFolder) {
    setError("");
    try {
      setArchiveEntries(moveArchiveEntryInArchive(id, folder));
      setArchiveNotice(`Hasil dipindahkan ke ${folder.feeder} / ${folder.category}.`);
    } catch (reason) {
      setError(`Gagal memindahkan hasil: ${String(reason)}`);
    }
  }

  function moveRecentRecordingToArchive(recording: RecentRecording, folder: AnalysisArchiveFolder) {
    setError("");
    try {
      setArchiveEntries(archiveRecentRecording(recording, folder));
      setRecent((previous) => forgetRecording(previous, recording.path));
      setShowArchive(true);
      setShowComparison(false);
      setArchiveNotice(`Rekaman dipindahkan ke Analisa OK / ${folder.feeder} / ${folder.category}.`);
      return true;
    } catch (reason) {
      setError(`Gagal memindahkan rekaman: ${String(reason)}`);
      return false;
    }
  }


  // Window-level handlers read the latest functions through refs, so they register once.
  const openRef = useRef(openRecording);
  const loadRef = useRef(loadRecording);
  const busyRef = useRef(busy);
  openRef.current = openRecording;
  loadRef.current = loadRecording;
  busyRef.current = busy;

  // Ctrl+O opens a file from any screen, as in other desktop apps.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
        event.preventDefault();
        if (!busyRef.current) void openRef.current();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // A recording dropped anywhere on the window opens it.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (payload.type === "enter") setDragActive(true);
        else if (payload.type === "leave") setDragActive(false);
        else if (payload.type === "drop") {
          setDragActive(false);
          const path = payload.paths.find(isRecordingFile) ?? payload.paths[0];
          if (path && !busyRef.current) void loadRef.current(path);
        }
      })
      .then((stop) => (disposed ? stop() : (unlisten = stop)))
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // The window title names the open file, like other document-based apps.
  useEffect(() => {
    getCurrentWindow()
      .setTitle(recordPath ? `${fileNameOf(recordPath)} – ${APP_TITLE}` : APP_TITLE)
      .catch(() => undefined);
  }, [recordPath]);

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark" aria-hidden="true">
            {/* A sine with a fault spike: the recorder's subject. */}
            <svg viewBox="0 0 20 20" width="18" height="18">
              <path d="M1 10 Q3.5 4 6 10 T11 10 L13 3 L15 17 L16.5 10 H19" />
            </svg>
          </div>
          <div>
            <div className="brand-title">{APP_TITLE}</div>
            <div className="brand-subtitle">Digital fault recorder</div>
          </div>
        </div>
        {record && (
          <div className="header-actions">
            <div className="record-identity" title={recordPath ?? undefined}>
              <span>{record.stationName}</span>
              <span className="identity-divider">/</span>
              <span>{record.deviceName}</span>
              <span className="identity-divider">·</span>
              <span>{record.sampleCount.toLocaleString("id-ID")} sampel</span>
            </div>
            <button
              className="button-subtle"
              onClick={closeRecording}
              disabled={busy}
              title={openedFrom === "archive" ? "Tutup dan kembali ke Analisa OK" : "Tutup dan kembali ke daftar rekaman"}
            >
              Tutup rekaman
            </button>
            <button className="button-primary" onClick={openRecording} disabled={busy} title="Ctrl+O">
              {busy ? "Memuat…" : "Buka file DFR"}
            </button>
          </div>
        )}
      </header>

      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button aria-label="Tutup pesan" onClick={() => setError("")}>×</button>
        </div>
      )}
      {archiveNotice && (
        <div className="success-banner" role="status">
          <span>{archiveNotice}</span>
          {record && (
            <button
              className="banner-action"
              onClick={() => {
                closeRecording();
                setShowArchive(true);
              }}
            >
              Lihat di Analisa OK
            </button>
          )}
          <button aria-label="Tutup notifikasi" onClick={() => setArchiveNotice("")}>×</button>
        </div>
      )}

      {dragActive && (
        <div className="drop-overlay" aria-hidden="true">
          <span>Lepas untuk membuka rekaman</span>
        </div>
      )}

      {!record ? (
        <StartScreen
          recent={recent}
          busy={busy}
          loadingPath={loadingPath}
          onOpen={openRecording}
          onOpenRecent={(path) => void loadRecording(path, showArchive ? "archive" : "list")}
          onForget={(path) => setRecent((previous) => forgetRecording(previous, path))}
          showArchive={showArchive}
          onToggleArchive={() => {
            setShowComparison(false);
            setShowArchive((current) => !current);
          }}
          showComparison={showComparison}
          onCompareRecent={() => {
            setShowArchive(false);
            setShowComparison(true);
          }}
          onExitComparison={() => setShowComparison(false)}
          settings={settings}
          onSettingChange={updateSetting}
          onComparisonBusyChange={setComparisonBusy}
          archiveEntries={archiveEntries}
          availableFeeders={archiveFeeders}
          onMoveArchive={moveArchivedAnalysis}
          onMoveRecentToArchive={moveRecentRecordingToArchive}
        />
      ) : (
        <>
          <nav className="tabbar" aria-label="Bagian aplikasi">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                className={activeTab === tab.id ? "tab active" : "tab"}
                aria-current={activeTab === tab.id ? "page" : undefined}
                onClick={() => setActiveTab(tab.id)}
              >
                <span className="tab-symbol" aria-hidden="true">{tab.symbol}</span> {tab.label}
              </button>
            ))}
            {activeTab === "waveform" && feeder ? (
              <WaveformToolbar
                record={record}
                selectedFeederName={feeder.name}
                durationMarkers={durationMarkers}
                onFeederChange={selectFeeder}
                onZoom={zoomAll}
                onResetZoom={() => setTimeBounds(null)}
                canZoomIn={visibleSpanMs > minZoomSpanMs + 1e-6}
                canZoomOut={timeBounds !== null}
              />
            ) : (
              <div className="record-meta">
                <span>{record.lineFrequencyHz} Hz</span>
                <span className="meta-dot" />
                <span>{record.sampleRateHz.toLocaleString("id-ID")} Hz sampling</span>
                <span className="meta-dot" />
                <span>{record.channels.filter((channel) => !channel.digital).length} analog</span>
              </div>
            )}
          </nav>

          {activeTab === "waveform" && (
            <WaveformPage
              record={record}
              feeder={feeder}
              waveforms={waveforms.data ?? []}
              digitalSignals={digital.data}
              digitalError={digital.error}
              onFeederChange={selectFeeder}
              metrics={metrics.data}
              metricsError={metrics.error}
              harmonics={harmonics.data}
              harmonicsError={harmonics.error}
              criteria={criteria}
              settings={settings}
              lightningActivity={lightningActivity}
              onLightningActivityChange={setLightningActivity}
              timeBounds={timeBounds}
              durationMarkers={durationMarkers}
              onDurationMarkerChange={moveDurationMarker}
              onBoundsChange={updateTimeBounds}
              onOpenAnalysis={() => setActiveTab("analysis")}
            />
          )}
          {activeTab === "analysis" && (
            <AnalysisPage
              record={record}
              selectedFeederName={selectedFeeder}
              onFeederChange={selectFeeder}
              settings={settings}
              onSettingChange={updateSetting}
              lightningActivity={lightningActivity}
              onLightningActivityChange={setLightningActivity}
              sample={sample}
              onSampleChange={setSample}
              durationMarkers={durationMarkers}
              analysis={analysis.data}
              metrics={metrics.data}
              metricsError={metrics.error}
              harmonics={harmonics.data}
              criteria={criteria}
              tree={tree}
              likelihood={likelihood}
            />
          )}
          {activeTab === "flowchart" && (
            <AnalysisFlowchart
              analysis={analysis.data}
              metrics={metrics.data}
              harmonics={harmonics.data}
              harmonicsError={harmonics.error}
              criteria={criteria}
              tree={tree}
              likelihood={likelihood}
              settings={settings}
              lightningActivity={lightningActivity}
              onLightningActivityChange={setLightningActivity}
              sample={sample}
              sampleRateHz={record.sampleRateHz}
              canSaveApproved={Boolean(
                !busy && recordPath && metrics.data && analysis.data && likelihood && tree.activeOutcome,
              )}
              onSaveApproved={() => void saveApprovedAnalysis()}
            />
          )}
          {activeTab === "journal" && <JournalPage />}
        </>
      )}

      <footer className="statusbar">
        <span className={busy || comparisonBusy ? "status-state busy" : "status-state"}>
          {busy && loadingPath
            ? `Memuat ${fileNameOf(loadingPath)}…`
            : comparisonBusy
              ? "Menghitung perbandingan…"
              : "Siap"}
        </span>
        {recordPath && <span className="status-path" title={recordPath}>{recordPath}</span>}
        <span className="status-keys"><kbd>Ctrl+O</kbd> Buka file</span>
      </footer>
      <SplashScreen title={APP_TITLE} subtitle="Digital fault recorder" />
    </main>
  );
}

export default App;
