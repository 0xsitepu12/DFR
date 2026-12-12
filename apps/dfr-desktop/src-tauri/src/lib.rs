//! Tauri commands for the DFR desktop app. The recording is parsed once by `load_record`
//! and kept in [`AppState`]; every other command reads from it.

use std::ops::RangeInclusive;
use std::sync::Mutex;

use dfr_core::analysis::{
    Phase,
    classify::{PhaseCurrents, classify},
    locate::{FaultLoopInputs, LineParameters, LocateError, LocateResult, locate},
};
use dfr_core::digital::{MIN_STATE_MS, SignalKind, bay_signals, state_changes};
use dfr_core::feeder::{Feeder, detect_feeders, incomplete_feeders};
use dfr_core::model::{AnalogChannel, Recording};
use serde::{Deserialize, Serialize};
use tauri::State;

mod measurements;
use measurements::{
    ChecklistMetrics, HarmonicChannel, HarmonicSpectrum, MAX_HARMONIC_ORDER, animal_criteria_met,
    difference_fundamental_rms_by_cycle, faulted_phase, measure_channel_rms_change,
    measure_current_rms_change, measure_harmonic_content, measure_voltage_rms_change,
    spectral_metrics_by_cycle,
};

/// Points per waveform sent to the chart; longer channels keep each bucket's min and max.
const MAX_WAVE_POINTS: usize = 6000;

/// Commands report failures as a message the UI shows as-is.
type CommandResult<T> = Result<T, String>;

#[derive(Default)]
struct AppState {
    recording: Mutex<Option<Recording>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordSummary {
    station_name: String,
    device_name: String,
    line_frequency_hz: f64,
    sample_rate_hz: f64,
    sample_count: usize,
    trigger_sample_index: usize,
    start_epoch_seconds_local: f64,
    channels: Vec<ChannelSummary>,
    feeders: Vec<FeederSummary>,
    incomplete_feeders: Vec<IncompleteFeeder>,
}

#[derive(Serialize)]
struct ChannelSummary {
    name: String,
    unit: String,
    min_value: f32,
    max_value: f32,
    digital: bool,
}

#[derive(Serialize)]
struct FeederSummary {
    name: String,
    vr: String,
    vs: String,
    vt: String,
    ir: String,
    is: String,
    it: String,
    ground: String,
}

#[derive(Serialize)]
struct IncompleteFeeder {
    name: String,
    missing: Vec<&'static str>,
}

#[derive(Serialize)]
struct WaveSeries {
    name: String,
    unit: String,
    min_value: f32,
    max_value: f32,
    points: Vec<WavePoint>,
}

#[derive(Serialize)]
struct WavePoint {
    x: f64,
    y: f32,
}

/// Parameters of one `analyze_record` call; the names match the frontend's settings.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnalysisRequest {
    feeder_name: String,
    sample: usize,
    line_length_km: f64,
    x1_ohm_per_km: f64,
    /// Zero-sequence reactance, for the ground-loop compensation k0.
    x0_ohm_per_km: f64,
    nominal_current_amps: f64,
    /// Phase pickup as a multiple of the nominal current.
    phase_ratio: f64,
    /// Ground pickup as a multiple of the nominal current.
    ground_ratio: f64,
    /// The chart markers: the animal (harmonic) check reads the faulted phase over this range.
    event_start_sample: usize,
    event_end_sample: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AnalysisSummary {
    fault_type: String,
    animal_criteria_met: Option<bool>,
    /// The faulted phase current of a single-phase-to-ground fault, whose harmonics decide HEWAN.
    faulted_current_channel: Option<String>,
    location: Option<LocationSummary>,
    location_message: Option<&'static str>,
}

/// One digital channel of a bay: breaker position, trip, reclose and so on.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DigitalSignal {
    name: String,
    bay: String,
    /// The channel name without the bay, e.g. "CB STATUS PHASA T".
    signal: String,
    kind: &'static str,
    phase: Option<char>,
    /// Breakers only: whether a high state means the breaker is open (lepas).
    high_means_open: bool,
    initial_state: bool,
    /// Samples where the state flips; flickers shorter than `MIN_STATE_MS` are left out.
    changes: Vec<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LocationSummary {
    distance_km: f64,
    percent_of_line: f64,
    outside_line: bool,
    /// The k0 applied to a phase-to-ground loop, `None` for the other loops.
    residual_compensation: Option<f64>,
}

#[tauri::command]
fn load_record(path: String, state: State<'_, AppState>) -> CommandResult<RecordSummary> {
    let bytes = std::fs::read(&path).map_err(|error| format!("Gagal membaca file: {error}"))?;
    let record = dfr_core::load_record(&bytes)
        .map_err(|error| format!("Gagal membaca format DFR: {error}"))?;
    let summary = record_summary(&record);

    *state
        .recording
        .lock()
        .map_err(|_| "Status rekaman tidak tersedia.".to_string())? = Some(record);
    Ok(summary)
}

#[tauri::command]
fn get_waveforms(
    feeder_name: String,
    state: State<'_, AppState>,
) -> CommandResult<Vec<WaveSeries>> {
    with_recording(&state, |recording| {
        let feeder = find_feeder(recording, &feeder_name)?;
        let sample_interval_ms = 1000.0 / recording.sample_rate_hz;

        voltage_names(&feeder)
            .into_iter()
            .chain(current_names(&feeder))
            .chain([feeder.ground.as_str()])
            .map(|name| {
                let channel = recording
                    .analog(name)
                    .ok_or_else(|| format!("Channel {name} tidak tersedia."))?;
                Ok(WaveSeries {
                    name: channel.name.clone(),
                    unit: channel.unit.clone(),
                    min_value: channel.min_value,
                    max_value: channel.max_value,
                    points: decimate_waveform(&channel.samples, sample_interval_ms),
                })
            })
            .collect()
    })
}

/// The digital channels of every bay in the recording, with their state changes.
#[tauri::command]
fn get_digital_signals(state: State<'_, AppState>) -> CommandResult<Vec<DigitalSignal>> {
    with_recording(&state, |recording| {
        let bays: Vec<String> = detect_feeders(recording)
            .into_iter()
            .map(|feeder| feeder.name)
            .collect();
        let min_samples = ((MIN_STATE_MS / 1000.0) * recording.sample_rate_hz).round().max(1.0);
        Ok(bay_signals(recording, &bays)
            .into_iter()
            .map(|signal| DigitalSignal {
                name: signal.channel.name.clone(),
                bay: signal.bay,
                signal: signal.signal,
                kind: match signal.kind {
                    SignalKind::Breaker => "breaker",
                    SignalKind::Trip => "trip",
                    SignalKind::Reclose => "reclose",
                    SignalKind::Protection => "protection",
                    SignalKind::Teleprotection => "teleprotection",
                    SignalKind::Other => "other",
                },
                phase: signal.phase,
                high_means_open: signal.high_means_open,
                initial_state: signal.channel.states.first().copied().unwrap_or(false),
                changes: state_changes(&signal.channel.states, min_samples as usize),
            })
            .collect())
    })
}

/// RMS before/after, ripple and per-cycle IN for the range between the chart markers.
/// The cycle just before the first marker is the pre-fault reference.
#[tauri::command]
fn measure_checklist_signals(
    feeder_name: String,
    event_start_sample: usize,
    event_end_sample: usize,
    state: State<'_, AppState>,
) -> CommandResult<ChecklistMetrics> {
    with_recording(&state, |recording| {
        let samples_per_cycle = samples_per_cycle(recording)?;
        let event =
            event_range(recording, event_start_sample, event_end_sample, samples_per_cycle)?;
        let baseline_start_sample = event_start_sample
            .checked_sub(samples_per_cycle)
            .ok_or_else(|| "Data sebelum awal rentang belum mencakup satu siklus.".to_string())?;
        let baseline = baseline_start_sample..event_start_sample;

        let feeder = find_feeder(recording, &feeder_name)?;
        let ground_channel = full_channel(recording, &feeder.ground)?;
        let fundamental_rms_by_cycle = |samples: &[f32]| -> CommandResult<Vec<Option<f64>>> {
            Ok(spectral_metrics_by_cycle(samples, samples_per_cycle)?
                .into_iter()
                .map(|cycle| cycle.map(|metrics| metrics.fundamental_rms))
                .collect())
        };
        let ground_fundamental_rms_by_cycle =
            fundamental_rms_by_cycle(&ground_channel.samples[event.clone()])?;
        let ground_fundamental_magnitude_by_cycle = ground_fundamental_rms_by_cycle
            .iter()
            .map(|rms| rms.map(|value| value * std::f64::consts::SQRT_2))
            .collect();
        let ground_fundamental_rms_by_cycle_full_record =
            fundamental_rms_by_cycle(&ground_channel.samples[..recording.sample_count])?;
        let full_record_by_cycle = |names: [&str; 3]| {
            measure_phases(recording, names, |channel| {
                fundamental_rms_by_cycle(&channel.samples[..recording.sample_count])
            })
        };
        let current_fundamental_rms_by_cycle_full_record =
            full_record_by_cycle(current_names(&feeder))?;
        let voltage_fundamental_rms_by_cycle_full_record =
            full_record_by_cycle(voltage_names(&feeder))?;
        let phase_voltages = voltage_names(&feeder)
            .into_iter()
            .map(|name| full_channel(recording, name))
            .collect::<CommandResult<Vec<_>>>()?;
        let line_to_line_voltage_fundamental_rms_by_cycle_full_record = [(0, 1), (1, 2), (2, 0)]
            .into_iter()
            .map(|(first, second)| {
                difference_fundamental_rms_by_cycle(
                    &phase_voltages[first].samples[..recording.sample_count],
                    &phase_voltages[second].samples[..recording.sample_count],
                    samples_per_cycle,
                )
            })
            .collect::<CommandResult<Vec<_>>>()?;

        Ok(ChecklistMetrics {
            baseline_start_sample,
            baseline_end_sample: event_start_sample - 1,
            event_start_sample,
            event_end_sample,
            voltage: measure_phases(recording, voltage_names(&feeder), |channel| {
                measure_voltage_rms_change(
                    channel,
                    &channel.samples[baseline.clone()],
                    &channel.samples[event.clone()],
                    samples_per_cycle,
                )
            })?,
            current: measure_phases(recording, current_names(&feeder), |channel| {
                measure_current_rms_change(
                    channel,
                    &channel.samples[baseline.clone()],
                    &channel.samples[event.clone()],
                    samples_per_cycle,
                )
            })?,
            ground: measure_channel_rms_change(
                ground_channel,
                &ground_channel.samples[baseline.clone()],
                &ground_channel.samples[event.clone()],
            )?,
            ground_fundamental_magnitude_by_cycle,
            ground_fundamental_rms_by_cycle,
            ground_fundamental_rms_by_cycle_full_record,
            current_fundamental_rms_by_cycle_full_record,
            voltage_fundamental_rms_by_cycle_full_record,
            line_to_line_voltage_fundamental_rms_by_cycle_full_record,
        })
    })
}

/// Harmonic orders 2..=10 (as far as the sampling rate allows) and THD for the marker range.
#[tauri::command]
fn measure_harmonics(
    feeder_name: String,
    event_start_sample: usize,
    event_end_sample: usize,
    state: State<'_, AppState>,
) -> CommandResult<HarmonicSpectrum> {
    with_recording(&state, |recording| {
        let samples_per_cycle = samples_per_cycle(recording)?;
        let event =
            event_range(recording, event_start_sample, event_end_sample, samples_per_cycle)?;
        let feeder = find_feeder(recording, &feeder_name)?;
        let harmonic_orders =
            (2..=MAX_HARMONIC_ORDER.min((samples_per_cycle - 1) / 2)).collect::<Vec<_>>();
        if harmonic_orders.is_empty() {
            return Err(
                "Sampling rate terlalu rendah untuk menghitung harmonisa orde kedua.".to_string(),
            );
        }

        let measure = |channel: &AnalogChannel| -> CommandResult<HarmonicChannel> {
            let (harmonic_percent, thd_percent) = measure_harmonic_content(
                &channel.samples[event.clone()],
                samples_per_cycle,
                &harmonic_orders,
            )?;
            Ok(HarmonicChannel {
                name: channel.name.clone(),
                unit: channel.unit.clone(),
                harmonic_percent,
                thd_percent,
            })
        };
        let voltage = measure_phases(recording, voltage_names(&feeder), measure)?;
        let current = measure_phases(recording, current_names(&feeder), measure)?;

        Ok(HarmonicSpectrum {
            harmonic_orders,
            voltage,
            current,
        })
    })
}

/// Fault classification, animal criteria and reactance-based location at one sample.
#[tauri::command]
fn analyze_record(
    request: AnalysisRequest,
    state: State<'_, AppState>,
) -> CommandResult<AnalysisSummary> {
    let AnalysisRequest {
        feeder_name,
        sample,
        line_length_km,
        x1_ohm_per_km,
        x0_ohm_per_km,
        nominal_current_amps,
        phase_ratio,
        ground_ratio,
        event_start_sample,
        event_end_sample,
    } = request;
    if [
        line_length_km,
        x1_ohm_per_km,
        x0_ohm_per_km,
        nominal_current_amps,
        phase_ratio,
        ground_ratio,
    ]
    .iter()
    .any(|value| !value.is_finite() || *value <= 0.0)
    {
        return Err("Parameter analisis harus berupa angka positif.".to_string());
    }

    with_recording(&state, |recording| {
        if sample >= recording.sample_count {
            return Err("Indeks sampel berada di luar rekaman.".to_string());
        }
        let feeder = find_feeder(recording, &feeder_name)?;
        let channel = |name: &str| -> &[f32] {
            recording
                .analog(name)
                .map(|channel| channel.samples.as_slice())
                .unwrap_or(&[])
        };

        let currents = PhaseCurrents {
            ir: channel(&feeder.ir),
            is: channel(&feeder.is),
            it: channel(&feeder.it),
            ground: channel(&feeder.ground),
        };
        let fault_type = classify(
            &currents,
            recording.sample_rate_hz,
            recording.line_frequency_hz,
            sample,
            nominal_current_amps,
            phase_ratio,
            ground_ratio,
        );
        let samples_per_cycle = samples_per_cycle(recording)?;
        // Markers outside the recording leave the animal check undecided, not the whole analysis.
        let animal_criteria_met =
            match event_range(recording, event_start_sample, event_end_sample, samples_per_cycle) {
                Ok(event) => animal_criteria_met(&fault_type, &currents, samples_per_cycle, event)?,
                Err(_) => None,
            };
        let faulted_current_channel = faulted_phase(&fault_type).map(|phase| match phase {
            Phase::R => feeder.ir.clone(),
            Phase::S => feeder.is.clone(),
            Phase::T => feeder.it.clone(),
        });
        let loop_inputs = FaultLoopInputs {
            vr: channel(&feeder.vr),
            vs: channel(&feeder.vs),
            vt: channel(&feeder.vt),
            ir: channel(&feeder.ir),
            is: channel(&feeder.is),
            it: channel(&feeder.it),
        };
        let location_result = locate(
            &fault_type,
            &loop_inputs,
            recording.sample_rate_hz,
            recording.line_frequency_hz,
            sample,
            &LineParameters {
                length_km: line_length_km,
                x1_ohm_per_km,
                x0_ohm_per_km,
            },
        );
        let (location, location_message) = match location_result {
            Ok(result) => (Some(location_summary(result)), None),
            Err(error) => (None, Some(locate_error_message(error))),
        };

        Ok(AnalysisSummary {
            fault_type: fault_type.to_string(),
            animal_criteria_met,
            faulted_current_channel,
            location,
            location_message,
        })
    })
}

fn record_summary(record: &Recording) -> RecordSummary {
    let analog = record.analog_channels.iter().map(|channel| ChannelSummary {
        name: channel.name.clone(),
        unit: channel.unit.clone(),
        min_value: channel.min_value,
        max_value: channel.max_value,
        digital: false,
    });
    let digital = record.digital_channels.iter().map(|channel| ChannelSummary {
        name: channel.name.clone(),
        unit: String::new(),
        min_value: 0.0,
        max_value: 1.0,
        digital: true,
    });

    RecordSummary {
        station_name: record.station_name.clone(),
        device_name: record.device_name.clone(),
        line_frequency_hz: record.line_frequency_hz,
        sample_rate_hz: record.sample_rate_hz,
        sample_count: record.sample_count,
        trigger_sample_index: record.trigger_sample_index,
        start_epoch_seconds_local: record.start_epoch_seconds_local,
        channels: analog.chain(digital).collect(),
        feeders: detect_feeders(record)
            .into_iter()
            .map(|feeder| FeederSummary {
                name: feeder.name,
                vr: feeder.vr,
                vs: feeder.vs,
                vt: feeder.vt,
                ir: feeder.ir,
                is: feeder.is,
                it: feeder.it,
                ground: feeder.ground,
            })
            .collect(),
        incomplete_feeders: incomplete_feeders(record)
            .into_iter()
            .map(|(name, missing)| IncompleteFeeder { name, missing })
            .collect(),
    }
}

/// Runs `action` against the open recording, or explains why there is none.
fn with_recording<T>(
    state: &AppState,
    action: impl FnOnce(&Recording) -> CommandResult<T>,
) -> CommandResult<T> {
    let recording = state
        .recording
        .lock()
        .map_err(|_| "Status rekaman tidak tersedia.".to_string())?;
    let recording = recording
        .as_ref()
        .ok_or_else(|| "Buka rekaman DFR terlebih dahulu.".to_string())?;
    action(recording)
}

fn find_feeder(recording: &Recording, name: &str) -> CommandResult<Feeder> {
    detect_feeders(recording)
        .into_iter()
        .find(|feeder| feeder.name == name)
        .ok_or_else(|| "Feeder tidak ditemukan dalam rekaman.".to_string())
}

fn voltage_names(feeder: &Feeder) -> [&str; 3] {
    [feeder.vr.as_str(), feeder.vs.as_str(), feeder.vt.as_str()]
}

fn current_names(feeder: &Feeder) -> [&str; 3] {
    [feeder.ir.as_str(), feeder.is.as_str(), feeder.it.as_str()]
}

/// An analog channel that holds every sample of the recording, so any range inside the
/// recording can be sliced from it.
fn full_channel<'a>(recording: &'a Recording, name: &str) -> CommandResult<&'a AnalogChannel> {
    let channel = recording
        .analog(name)
        .ok_or_else(|| format!("Channel {name} tidak tersedia."))?;
    if channel.samples.len() < recording.sample_count {
        return Err(format!(
            "Jumlah sampel channel {name} tidak mencukupi untuk rentang yang dipilih."
        ));
    }
    Ok(channel)
}

/// Applies `measure` to the three phase channels named, in order.
fn measure_phases<T>(
    recording: &Recording,
    names: [&str; 3],
    measure: impl Fn(&AnalogChannel) -> CommandResult<T>,
) -> CommandResult<Vec<T>> {
    names
        .into_iter()
        .map(|name| measure(full_channel(recording, name)?))
        .collect()
}

fn samples_per_cycle(recording: &Recording) -> CommandResult<usize> {
    let valid = |hz: f64| hz.is_finite() && hz > 0.0;
    if !valid(recording.sample_rate_hz) || !valid(recording.line_frequency_hz) {
        return Err("Frekuensi rekaman tidak valid untuk menghitung satu siklus.".to_string());
    }
    match (recording.sample_rate_hz / recording.line_frequency_hz).round() as usize {
        0 => Err("Jumlah sampel per siklus tidak valid.".to_string()),
        samples => Ok(samples),
    }
}

/// The sample range between the chart markers, checked to lie inside the recording and to
/// span at least one cycle.
fn event_range(
    recording: &Recording,
    start: usize,
    end: usize,
    samples_per_cycle: usize,
) -> CommandResult<RangeInclusive<usize>> {
    if start >= end || end >= recording.sample_count {
        return Err("Rentang kejadian tidak valid. Geser kedua penanda pada grafik.".to_string());
    }
    if end - start + 1 < samples_per_cycle {
        return Err("Rentang kejadian harus mencakup minimal satu siklus.".to_string());
    }
    Ok(start..=end)
}

fn locate_error_message(error: LocateError) -> &'static str {
    match error {
        LocateError::NoFault => "Tidak ada gangguan pada titik sampel ini.",
        LocateError::InsufficientSamples => {
            "Sampel sebelum titik ini belum cukup untuk analisis satu siklus."
        }
        LocateError::UnconfirmedFaultLoop => {
            "Loop gangguan belum terkonfirmasi karena arus tanah di bawah ambang."
        }
    }
}

fn location_summary(result: LocateResult) -> LocationSummary {
    LocationSummary {
        distance_km: result.distance_km,
        percent_of_line: result.percent_of_line,
        outside_line: result.outside_line,
        residual_compensation: result.residual_compensation,
    }
}

fn decimate_waveform(samples: &[f32], sample_interval_ms: f64) -> Vec<WavePoint> {
    if samples.len() <= MAX_WAVE_POINTS {
        return samples
            .iter()
            .enumerate()
            .map(|(index, &value)| WavePoint {
                x: index as f64 * sample_interval_ms,
                y: value,
            })
            .collect();
    }

    let bucket_size = samples.len().div_ceil(MAX_WAVE_POINTS);
    let mut points = Vec::with_capacity(MAX_WAVE_POINTS * 2 + 1);
    for (bucket_index, bucket) in samples.chunks(bucket_size).enumerate() {
        let start = bucket_index * bucket_size;
        let (min_index, min_value) = bucket
            .iter()
            .enumerate()
            .min_by(|(_, left), (_, right)| left.total_cmp(right))
            .expect("non-empty sample bucket");
        let (max_index, max_value) = bucket
            .iter()
            .enumerate()
            .max_by(|(_, left), (_, right)| left.total_cmp(right))
            .expect("non-empty sample bucket");
        let (first, second) = if min_index <= max_index {
            ((min_index, min_value), (max_index, max_value))
        } else {
            ((max_index, max_value), (min_index, min_value))
        };
        points.push(WavePoint {
            x: (start + first.0) as f64 * sample_interval_ms,
            y: *first.1,
        });
        if first.0 != second.0 {
            points.push(WavePoint {
                x: (start + second.0) as f64 * sample_interval_ms,
                y: *second.1,
            });
        }
    }

    if let Some(&last_value) = samples.last() {
        let last_index = samples.len() - 1;
        if points.last().map(|point| point.x) != Some(last_index as f64 * sample_interval_ms) {
            points.push(WavePoint {
                x: last_index as f64 * sample_interval_ms,
                y: last_value,
            });
        }
    }
    points
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            load_record,
            get_waveforms,
            get_digital_signals,
            measure_checklist_signals,
            measure_harmonics,
            analyze_record
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recording(sample_rate_hz: f64, sample_count: usize) -> Recording {
        Recording {
            station_name: String::new(),
            device_name: String::new(),
            line_frequency_hz: 50.0,
            sample_rate_hz,
            sample_count,
            trigger_sample_index: 0,
            start_epoch_seconds_local: 0.0,
            analog_channels: Vec::new(),
            digital_channels: Vec::new(),
        }
    }

    #[test]
    fn waveform_decimation_preserves_transients_and_end_sample() {
        let mut samples = vec![0.0; MAX_WAVE_POINTS + 1];
        samples[0] = -20.0;
        samples[1] = 20.0;
        *samples.last_mut().expect("sample vector is non-empty") = 3.0;

        let points = decimate_waveform(&samples, 0.1);

        assert!(points.iter().any(|point| point.y == -20.0));
        assert!(points.iter().any(|point| point.y == 20.0));
        assert_eq!(points.last().map(|point| point.y), Some(3.0));
        assert!(points.len() <= MAX_WAVE_POINTS * 2 + 1);
    }

    #[test]
    fn samples_per_cycle_rejects_invalid_frequencies() {
        assert_eq!(samples_per_cycle(&recording(1000.0, 100)), Ok(20));
        assert!(samples_per_cycle(&recording(0.0, 100)).is_err());
        assert!(samples_per_cycle(&recording(f64::NAN, 100)).is_err());
    }

    #[test]
    fn event_range_must_be_inside_the_recording_and_span_a_cycle() {
        let record = recording(1000.0, 100);

        assert_eq!(event_range(&record, 10, 29, 20), Ok(10..=29));
        assert!(event_range(&record, 10, 28, 20).is_err(), "shorter than one cycle");
        assert!(event_range(&record, 30, 10, 20).is_err(), "markers reversed");
        assert!(event_range(&record, 50, 100, 20).is_err(), "past the last sample");
    }
}
