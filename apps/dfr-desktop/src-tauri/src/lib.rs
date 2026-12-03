use std::sync::Mutex;

use dfr_core::analysis::{
    classify::{classify, FaultType, PhaseCurrents},
    locate::{locate, FaultLoopInputs, LocateError, LocateResult, LineParameters},
};
use dfr_core::feeder::{detect_feeders, incomplete_feeders};
use dfr_core::model::Recording;
use serde::Serialize;
use tauri::State;

const MAX_WAVE_POINTS: usize = 6000;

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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AnalysisSummary {
    fault_type: String,
    severity: &'static str,
    phase_threshold_amps: f64,
    ground_threshold_amps: f64,
    location: Option<LocationSummary>,
    location_message: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LocationSummary {
    distance_km: f64,
    percent_of_line: f64,
    outside_line: bool,
}

#[tauri::command]
fn load_record(path: String, state: State<'_, AppState>) -> Result<RecordSummary, String> {
    let bytes = std::fs::read(&path).map_err(|error| format!("Gagal membaca file: {error}"))?;
    let record = dfr_core::load_record(&bytes)
        .map_err(|error| format!("Gagal membaca format DFR: {error}"))?;
    let feeders = detect_feeders(&record);
    let incomplete = incomplete_feeders(&record);

    let summary = RecordSummary {
        station_name: record.station_name.clone(),
        device_name: record.device_name.clone(),
        line_frequency_hz: record.line_frequency_hz,
        sample_rate_hz: record.sample_rate_hz,
        sample_count: record.sample_count,
        trigger_sample_index: record.trigger_sample_index,
        start_epoch_seconds_local: record.start_epoch_seconds_local,
        channels: record
            .analog_channels
            .iter()
            .map(|channel| ChannelSummary {
                name: channel.name.clone(),
                unit: channel.unit.clone(),
                min_value: channel.min_value,
                max_value: channel.max_value,
                digital: false,
            })
            .chain(record.digital_channels.iter().map(|channel| ChannelSummary {
                name: channel.name.clone(),
                unit: String::new(),
                min_value: 0.0,
                max_value: 1.0,
                digital: true,
            }))
            .collect(),
        feeders: feeders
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
        incomplete_feeders: incomplete
            .into_iter()
            .map(|(name, missing)| IncompleteFeeder { name, missing })
            .collect(),
    };

    *state
        .recording
        .lock()
        .map_err(|_| "Status rekaman tidak tersedia.".to_string())? = Some(record);
    Ok(summary)
}

#[tauri::command]
fn get_waveforms(feeder_name: String, state: State<'_, AppState>) -> Result<Vec<WaveSeries>, String> {
    let recording = state
        .recording
        .lock()
        .map_err(|_| "Status rekaman tidak tersedia.".to_string())?;
    let recording = recording
        .as_ref()
        .ok_or_else(|| "Buka rekaman DFR terlebih dahulu.".to_string())?;
    let feeder = detect_feeders(recording)
        .into_iter()
        .find(|feeder| feeder.name == feeder_name)
        .ok_or_else(|| "Feeder tidak ditemukan dalam rekaman.".to_string())?;
    let sample_interval_ms = 1000.0 / recording.sample_rate_hz;

    [
        feeder.vr,
        feeder.vs,
        feeder.vt,
        feeder.ir,
        feeder.is,
        feeder.it,
        feeder.ground,
    ]
    .into_iter()
    .map(|name| {
        let channel = recording
            .analog(&name)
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
}

#[tauri::command]
fn analyze_record(
    feeder_name: String,
    sample: usize,
    length_km: f64,
    x1_ohm_per_km: f64,
    nominal_current_amps: f64,
    excitation_ratio: f64,
    ground_ratio: f64,
    state: State<'_, AppState>,
) -> Result<AnalysisSummary, String> {
    if [
        length_km,
        x1_ohm_per_km,
        nominal_current_amps,
        excitation_ratio,
        ground_ratio,
    ]
    .iter()
    .any(|value| !value.is_finite() || *value <= 0.0)
    {
        return Err("Parameter analisis harus berupa angka positif.".to_string());
    }

    let recording = state
        .recording
        .lock()
        .map_err(|_| "Status rekaman tidak tersedia.".to_string())?;
    let recording = recording
        .as_ref()
        .ok_or_else(|| "Buka rekaman DFR terlebih dahulu.".to_string())?;
    if sample >= recording.sample_count {
        return Err("Indeks sampel berada di luar rekaman.".to_string());
    }
    let feeder = detect_feeders(recording)
        .into_iter()
        .find(|feeder| feeder.name == feeder_name)
        .ok_or_else(|| "Feeder tidak ditemukan dalam rekaman.".to_string())?;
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
        excitation_ratio,
        ground_ratio,
    );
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
            length_km,
            x1_ohm_per_km,
        },
    );

    let (location, location_message) = match location_result {
        Ok(result) => (Some(location_summary(result)), None),
        Err(LocateError::NoFault) => (None, Some("Tidak ada gangguan pada titik sampel ini.")),
        Err(LocateError::InsufficientSamples) => (
            None,
            Some("Sampel sebelum titik ini belum cukup untuk analisis satu siklus."),
        ),
        Err(LocateError::UnconfirmedFaultLoop) => (
            None,
            Some("Loop gangguan belum terkonfirmasi karena arus tanah di bawah ambang."),
        ),
    };

    Ok(AnalysisSummary {
        severity: match &fault_type {
            FaultType::None => "normal",
            FaultType::SinglePhase(_)
            | FaultType::SinglePhaseToGround(_)
            | FaultType::PhaseToPhase(_, _) => "warning",
            FaultType::DoublePhaseToGround(_, _)
            | FaultType::ThreePhase
            | FaultType::ThreePhaseToGround => "danger",
        },
        fault_type: fault_type.to_string(),
        phase_threshold_amps: nominal_current_amps * excitation_ratio,
        ground_threshold_amps: nominal_current_amps * ground_ratio,
        location,
        location_message,
    })
}

fn location_summary(result: LocateResult) -> LocationSummary {
    LocationSummary {
        distance_km: result.distance_km,
        percent_of_line: result.percent_of_line,
        outside_line: result.outside_line,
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

#[cfg(test)]
mod tests {
    use super::*;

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
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            load_record,
            get_waveforms,
            analyze_record
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
