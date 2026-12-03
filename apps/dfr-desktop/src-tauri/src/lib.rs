use std::sync::Mutex;

use dfr_core::analysis::{
    Phase,
    classify::{FaultType, PhaseCurrents, classify},
    locate::{FaultLoopInputs, LineParameters, LocateError, LocateResult, locate},
};
use dfr_core::feeder::{detect_feeders, incomplete_feeders};
use dfr_core::model::{AnalogChannel, Recording};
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
struct ChecklistMetrics {
    baseline_start_sample: usize,
    baseline_end_sample: usize,
    event_start_sample: usize,
    event_end_sample: usize,
    voltage: Vec<VoltageRmsChange>,
    current: Vec<CurrentRmsChange>,
    ground: ChannelRmsChange,
    ground_fundamental_magnitude_by_cycle: Vec<Option<f64>>,
    ground_fundamental_rms_by_cycle: Vec<Option<f64>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChannelRmsChange {
    name: String,
    unit: String,
    baseline_rms: f64,
    event_rms: f64,
    delta_rms: f64,
    change_percent: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VoltageRmsChange {
    name: String,
    unit: String,
    baseline_rms: f64,
    event_rms: f64,
    delta_rms: f64,
    change_percent: Option<f64>,
    ripple_percent: Option<f64>,
    ripple_percent_by_cycle: Vec<Option<f64>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CurrentRmsChange {
    name: String,
    unit: String,
    baseline_rms: f64,
    event_rms: f64,
    delta_rms: f64,
    change_percent: Option<f64>,
    fundamental_rms_by_cycle: Vec<Option<f64>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HarmonicSpectrum {
    harmonic_orders: Vec<usize>,
    voltage: Vec<HarmonicChannel>,
    current: Vec<HarmonicChannel>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HarmonicChannel {
    name: String,
    unit: String,
    harmonic_percent: Vec<Option<f64>>,
    thd_percent: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AnalysisSummary {
    fault_type: String,
    cause: &'static str,
    animal_criteria_met: Option<bool>,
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
            .chain(
                record
                    .digital_channels
                    .iter()
                    .map(|channel| ChannelSummary {
                        name: channel.name.clone(),
                        unit: String::new(),
                        min_value: 0.0,
                        max_value: 1.0,
                        digital: true,
                    }),
            )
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
fn get_waveforms(
    feeder_name: String,
    state: State<'_, AppState>,
) -> Result<Vec<WaveSeries>, String> {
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
fn measure_checklist_signals(
    feeder_name: String,
    event_start_sample: usize,
    event_end_sample: usize,
    state: State<'_, AppState>,
) -> Result<ChecklistMetrics, String> {
    let recording = state
        .recording
        .lock()
        .map_err(|_| "Status rekaman tidak tersedia.".to_string())?;
    let recording = recording
        .as_ref()
        .ok_or_else(|| "Buka rekaman DFR terlebih dahulu.".to_string())?;
    if !recording.sample_rate_hz.is_finite()
        || recording.sample_rate_hz <= 0.0
        || !recording.line_frequency_hz.is_finite()
        || recording.line_frequency_hz <= 0.0
    {
        return Err("Frekuensi rekaman tidak valid untuk menghitung satu siklus.".to_string());
    }
    if event_start_sample >= recording.sample_count
        || event_end_sample >= recording.sample_count
        || event_start_sample >= event_end_sample
    {
        return Err("Rentang kejadian tidak valid. Geser kedua penanda pada grafik.".to_string());
    }

    let samples_per_cycle =
        (recording.sample_rate_hz / recording.line_frequency_hz).round() as usize;
    if samples_per_cycle == 0 {
        return Err("Jumlah sampel per siklus tidak valid.".to_string());
    }
    if event_end_sample - event_start_sample + 1 < samples_per_cycle {
        return Err("Rentang kejadian harus mencakup minimal satu siklus.".to_string());
    }
    let baseline_start_sample = event_start_sample
        .checked_sub(samples_per_cycle)
        .ok_or_else(|| "Data sebelum awal rentang belum mencakup satu siklus.".to_string())?;
    let baseline = baseline_start_sample..event_start_sample;
    let event = event_start_sample..=event_end_sample;

    let feeder = detect_feeders(recording)
        .into_iter()
        .find(|feeder| feeder.name == feeder_name)
        .ok_or_else(|| "Feeder tidak ditemukan dalam rekaman.".to_string())?;
    let ground_channel = recording
        .analog(&feeder.ground)
        .ok_or_else(|| format!("Channel {} tidak tersedia.", feeder.ground))?;
    if ground_channel.samples.len() < recording.sample_count {
        return Err(format!(
            "Jumlah sampel channel {} tidak mencukupi untuk rentang yang dipilih.",
            feeder.ground
        ));
    }
    let ground_spectrum =
        spectral_metrics_by_cycle(&ground_channel.samples[event.clone()], samples_per_cycle)?;
    let ground_fundamental_magnitude_by_cycle = ground_spectrum
        .iter()
        .map(|cycle| cycle.map(|metrics| metrics.fundamental_rms * std::f64::consts::SQRT_2))
        .collect();
    let ground_fundamental_rms_by_cycle = ground_spectrum
        .iter()
        .map(|cycle| cycle.map(|metrics| metrics.fundamental_rms))
        .collect();
    let ground = measure_channel_rms_change(
        ground_channel,
        &ground_channel.samples[baseline.clone()],
        &ground_channel.samples[event.clone()],
    )?;

    let measure_voltage_channels = |names: [&str; 3]| -> Result<Vec<VoltageRmsChange>, String> {
        names
            .into_iter()
            .map(|name| {
                let channel = recording
                    .analog(name)
                    .ok_or_else(|| format!("Channel {name} tidak tersedia."))?;
                if channel.samples.len() < recording.sample_count {
                    return Err(format!(
                        "Jumlah sampel channel {name} tidak mencukupi untuk rentang yang dipilih."
                    ));
                }
                measure_voltage_rms_change(
                    channel,
                    &channel.samples[baseline.clone()],
                    &channel.samples[event.clone()],
                    samples_per_cycle,
                )
            })
            .collect()
    };
    let measure_current_channels = |names: [&str; 3]| -> Result<Vec<CurrentRmsChange>, String> {
        names
            .into_iter()
            .map(|name| {
                let channel = recording
                    .analog(name)
                    .ok_or_else(|| format!("Channel {name} tidak tersedia."))?;
                if channel.samples.len() < recording.sample_count {
                    return Err(format!(
                        "Jumlah sampel channel {name} tidak mencukupi untuk rentang yang dipilih."
                    ));
                }
                measure_current_rms_change(
                    channel,
                    &channel.samples[baseline.clone()],
                    &channel.samples[event.clone()],
                    samples_per_cycle,
                )
            })
            .collect()
    };

    Ok(ChecklistMetrics {
        baseline_start_sample,
        baseline_end_sample: event_start_sample - 1,
        event_start_sample,
        event_end_sample,
        voltage: measure_voltage_channels([
            feeder.vr.as_str(),
            feeder.vs.as_str(),
            feeder.vt.as_str(),
        ])?,
        current: measure_current_channels([
            feeder.ir.as_str(),
            feeder.is.as_str(),
            feeder.it.as_str(),
        ])?,
        ground,
        ground_fundamental_magnitude_by_cycle,
        ground_fundamental_rms_by_cycle,
    })
}

#[tauri::command]
fn measure_harmonics(
    feeder_name: String,
    event_start_sample: usize,
    event_end_sample: usize,
    state: State<'_, AppState>,
) -> Result<HarmonicSpectrum, String> {
    let recording = state
        .recording
        .lock()
        .map_err(|_| "Status rekaman tidak tersedia.".to_string())?;
    let recording = recording
        .as_ref()
        .ok_or_else(|| "Buka rekaman DFR terlebih dahulu.".to_string())?;
    if !recording.sample_rate_hz.is_finite()
        || recording.sample_rate_hz <= 0.0
        || !recording.line_frequency_hz.is_finite()
        || recording.line_frequency_hz <= 0.0
    {
        return Err("Frekuensi rekaman tidak valid untuk menghitung harmonisa.".to_string());
    }
    if event_start_sample >= recording.sample_count
        || event_end_sample >= recording.sample_count
        || event_start_sample >= event_end_sample
    {
        return Err("Rentang harmonisa tidak valid. Geser kedua penanda pada grafik.".to_string());
    }

    let samples_per_cycle =
        (recording.sample_rate_hz / recording.line_frequency_hz).round() as usize;
    if samples_per_cycle == 0 {
        return Err("Jumlah sampel per siklus tidak valid.".to_string());
    }
    let event = event_start_sample..=event_end_sample;
    if event_end_sample - event_start_sample + 1 < samples_per_cycle {
        return Err("Rentang harmonisa harus mencakup minimal satu siklus.".to_string());
    }

    let feeder = detect_feeders(recording)
        .into_iter()
        .find(|feeder| feeder.name == feeder_name)
        .ok_or_else(|| "Feeder tidak ditemukan dalam rekaman.".to_string())?;
    let harmonic_orders =
        (2..=MAX_HARMONIC_ORDER.min((samples_per_cycle - 1) / 2)).collect::<Vec<_>>();
    if harmonic_orders.is_empty() {
        return Err(
            "Sampling rate terlalu rendah untuk menghitung harmonisa orde kedua.".to_string(),
        );
    }

    let (voltage, current) = {
        let measure_channels = |names: [&str; 3]| -> Result<Vec<HarmonicChannel>, String> {
            names
                .into_iter()
                .map(|name| {
                    let channel = recording
                        .analog(name)
                        .ok_or_else(|| format!("Channel {name} tidak tersedia."))?;
                    let samples = channel
                        .samples
                        .get(event.clone())
                        .ok_or_else(|| format!("Sampel channel {name} tidak mencukupi."))?;
                    let (harmonic_percent, thd_percent) =
                        measure_harmonic_content(samples, samples_per_cycle, &harmonic_orders)?;
                    Ok(HarmonicChannel {
                        name: channel.name.clone(),
                        unit: channel.unit.clone(),
                        harmonic_percent,
                        thd_percent,
                    })
                })
                .collect()
        };

        (
            measure_channels([feeder.vr.as_str(), feeder.vs.as_str(), feeder.vt.as_str()])?,
            measure_channels([feeder.ir.as_str(), feeder.is.as_str(), feeder.it.as_str()])?,
        )
    };

    Ok(HarmonicSpectrum {
        harmonic_orders,
        voltage,
        current,
    })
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
    let animal_criteria_met = animal_criteria_met(
        &fault_type,
        &currents,
        recording.sample_rate_hz,
        recording.line_frequency_hz,
        sample,
    )?;
    let cause = if animal_criteria_met == Some(true) {
        "Hewan"
    } else {
        "Belum diketahui"
    };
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
        cause,
        animal_criteria_met,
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

fn measure_channel_rms_change(
    channel: &AnalogChannel,
    baseline_samples: &[f32],
    event_samples: &[f32],
) -> Result<ChannelRmsChange, String> {
    let baseline_rms = rms(baseline_samples)?;
    let event_rms = rms(event_samples)?;
    let delta_rms = event_rms - baseline_rms;
    let change_percent = (baseline_rms > f64::EPSILON).then_some(delta_rms / baseline_rms * 100.0);

    Ok(ChannelRmsChange {
        name: channel.name.clone(),
        unit: channel.unit.clone(),
        baseline_rms,
        event_rms,
        delta_rms,
        change_percent,
    })
}

fn measure_voltage_rms_change(
    channel: &AnalogChannel,
    baseline_samples: &[f32],
    event_samples: &[f32],
    samples_per_cycle: usize,
) -> Result<VoltageRmsChange, String> {
    let change = measure_channel_rms_change(channel, baseline_samples, event_samples)?;
    let spectrum = spectral_metrics_by_cycle(event_samples, samples_per_cycle)?;
    let ripple_percent_by_cycle = spectrum
        .iter()
        .map(|cycle| cycle.map(|metrics| metrics.non_fundamental_percent))
        .collect::<Vec<_>>();
    let ripple_percent = ripple_percent_by_cycle
        .iter()
        .filter_map(|value| *value)
        .reduce(f64::max);

    Ok(VoltageRmsChange {
        name: change.name,
        unit: change.unit,
        baseline_rms: change.baseline_rms,
        event_rms: change.event_rms,
        delta_rms: change.delta_rms,
        change_percent: change.change_percent,
        ripple_percent,
        ripple_percent_by_cycle,
    })
}

fn measure_current_rms_change(
    channel: &AnalogChannel,
    baseline_samples: &[f32],
    event_samples: &[f32],
    samples_per_cycle: usize,
) -> Result<CurrentRmsChange, String> {
    let change = measure_channel_rms_change(channel, baseline_samples, event_samples)?;
    let spectrum = spectral_metrics_by_cycle(event_samples, samples_per_cycle)?;

    Ok(CurrentRmsChange {
        name: change.name,
        unit: change.unit,
        baseline_rms: change.baseline_rms,
        event_rms: change.event_rms,
        delta_rms: change.delta_rms,
        change_percent: change.change_percent,
        fundamental_rms_by_cycle: spectrum
            .iter()
            .map(|cycle| cycle.map(|metrics| metrics.fundamental_rms))
            .collect(),
    })
}

#[derive(Clone, Copy)]
struct CycleSpectralMetrics {
    fundamental_rms: f64,
    non_fundamental_percent: f64,
}

const MAX_HARMONIC_ORDER: usize = 10;

fn measure_harmonic_content(
    samples: &[f32],
    samples_per_cycle: usize,
    harmonic_orders: &[usize],
) -> Result<(Vec<Option<f64>>, Option<f64>), String> {
    if samples_per_cycle == 0 {
        return Err("Jumlah sampel per siklus tidak valid untuk menghitung harmonisa.".to_string());
    }
    let cycles = samples.chunks_exact(samples_per_cycle);
    if cycles.len() == 0 {
        return Err("Rentang harmonisa harus mencakup minimal satu siklus.".to_string());
    }

    let mut fundamental_square_sum = 0.0;
    let mut harmonic_square_sums = vec![0.0; harmonic_orders.len()];
    let mut valid_cycle_count = 0usize;

    for cycle in cycles {
        if cycle.iter().any(|sample| !sample.is_finite()) {
            return Err("Sampel tidak valid ditemukan saat menghitung harmonisa.".to_string());
        }
        let count = cycle.len() as f64;
        let mean = cycle.iter().map(|sample| *sample as f64).sum::<f64>() / count;
        let mut cycle_magnitudes = Vec::with_capacity(harmonic_orders.len() + 1);
        for order in std::iter::once(&1usize).chain(harmonic_orders.iter()) {
            let mut real = 0.0;
            let mut imaginary = 0.0;
            for (index, sample) in cycle.iter().enumerate() {
                let angle = 2.0 * std::f64::consts::PI * *order as f64 * index as f64 / count;
                let centered = *sample as f64 - mean;
                real += centered * angle.cos();
                imaginary -= centered * angle.sin();
            }
            let rms_magnitude = 2.0 / count * real.hypot(imaginary) / std::f64::consts::SQRT_2;
            cycle_magnitudes.push(rms_magnitude);
        }

        if cycle_magnitudes[0] <= f64::EPSILON {
            continue;
        }
        fundamental_square_sum += cycle_magnitudes[0].powi(2);
        for (sum, magnitude) in harmonic_square_sums.iter_mut().zip(&cycle_magnitudes[1..]) {
            *sum += magnitude.powi(2);
        }
        valid_cycle_count += 1;
    }

    if valid_cycle_count == 0 {
        return Ok((vec![None; harmonic_orders.len()], None));
    }

    let fundamental_rms = (fundamental_square_sum / valid_cycle_count as f64).sqrt();
    let harmonic_rms = harmonic_square_sums
        .iter()
        .map(|sum| (sum / valid_cycle_count as f64).sqrt())
        .collect::<Vec<_>>();
    let harmonic_percent = harmonic_rms
        .iter()
        .map(|magnitude| Some(magnitude / fundamental_rms * 100.0))
        .collect::<Vec<_>>();
    let thd_percent = Some(
        harmonic_rms
            .iter()
            .map(|magnitude| magnitude.powi(2))
            .sum::<f64>()
            .sqrt()
            / fundamental_rms
            * 100.0,
    );

    Ok((harmonic_percent, thd_percent))
}

fn animal_criteria_met(
    fault_type: &FaultType,
    currents: &PhaseCurrents,
    sample_rate_hz: f64,
    line_frequency_hz: f64,
    at_sample: usize,
) -> Result<Option<bool>, String> {
    let phase = match fault_type {
        FaultType::SinglePhaseToGround(phase) => *phase,
        _ => return Ok(Some(false)),
    };
    if !sample_rate_hz.is_finite()
        || sample_rate_hz <= 0.0
        || !line_frequency_hz.is_finite()
        || line_frequency_hz <= 0.0
    {
        return Err("Frekuensi rekaman tidak valid untuk klasifikasi penyebab.".to_string());
    }

    let samples_per_cycle = (sample_rate_hz / line_frequency_hz).round() as usize;
    if samples_per_cycle == 0 {
        return Ok(None);
    }
    let Some(end_sample) = at_sample.checked_add(1) else {
        return Ok(None);
    };
    let Some(start_sample) = end_sample.checked_sub(samples_per_cycle) else {
        return Ok(None);
    };
    let phase_current = match phase {
        Phase::R => currents.ir,
        Phase::S => currents.is,
        Phase::T => currents.it,
    };
    let Some(samples) = phase_current.get(start_sample..end_sample) else {
        return Ok(None);
    };

    let highest_order = MAX_HARMONIC_ORDER.min((samples_per_cycle - 1) / 2);
    if highest_order < 6 {
        return Ok(None);
    }
    let harmonic_orders = (2..=highest_order).collect::<Vec<_>>();
    let (harmonic_percent, thd_percent) =
        measure_harmonic_content(samples, samples_per_cycle, &harmonic_orders)?;
    let required_harmonics_present = [2, 4, 6].into_iter().all(|order| {
        harmonic_orders
            .iter()
            .position(|candidate| *candidate == order)
            .and_then(|index| harmonic_percent.get(index))
            .copied()
            .flatten()
            .is_some_and(|percent| percent >= 3.0)
    });

    Ok(Some(
        required_harmonics_present && thd_percent.is_some_and(|percent| percent >= 20.0),
    ))
}

fn spectral_metrics_by_cycle(
    samples: &[f32],
    samples_per_cycle: usize,
) -> Result<Vec<Option<CycleSpectralMetrics>>, String> {
    if samples_per_cycle == 0 {
        return Err("Jumlah sampel per siklus tidak valid untuk menghitung ripple.".to_string());
    }

    samples
        .chunks_exact(samples_per_cycle)
        .map(|cycle| {
            if cycle.iter().any(|sample| !sample.is_finite()) {
                return Err("Sampel tidak valid ditemukan saat menghitung ripple.".to_string());
            }

            let count = cycle.len() as f64;
            let mean = cycle.iter().map(|sample| *sample as f64).sum::<f64>() / count;
            let mut real = 0.0;
            let mut imaginary = 0.0;
            for (index, sample) in cycle.iter().enumerate() {
                let angle = 2.0 * std::f64::consts::PI * index as f64 / count;
                let centered = *sample as f64 - mean;
                real += centered * angle.cos();
                imaginary -= centered * angle.sin();
            }
            let scale = 2.0 / count;
            real *= scale;
            imaginary *= scale;
            let fundamental_rms =
                (real * real + imaginary * imaginary).sqrt() / std::f64::consts::SQRT_2;
            if fundamental_rms <= f64::EPSILON {
                return Ok(None);
            }

            let residual_mean_square = cycle
                .iter()
                .enumerate()
                .map(|(index, sample)| {
                    let angle = 2.0 * std::f64::consts::PI * index as f64 / count;
                    let fundamental = mean + real * angle.cos() - imaginary * angle.sin();
                    let residual = *sample as f64 - fundamental;
                    residual * residual
                })
                .sum::<f64>()
                / count;
            Ok(Some(CycleSpectralMetrics {
                fundamental_rms,
                non_fundamental_percent: residual_mean_square.sqrt() / fundamental_rms * 100.0,
            }))
        })
        .collect()
}

fn rms(samples: &[f32]) -> Result<f64, String> {
    if samples.is_empty() {
        return Err("Rentang sampel kosong untuk menghitung RMS.".to_string());
    }
    if samples.iter().any(|sample| !sample.is_finite()) {
        return Err("Sampel tidak valid ditemukan pada rentang RMS.".to_string());
    }

    let mean_square = samples
        .iter()
        .map(|sample| {
            let value = *sample as f64;
            value * value
        })
        .sum::<f64>()
        / samples.len() as f64;
    Ok(mean_square.sqrt())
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

    #[test]
    fn rms_change_reports_signed_delta_and_percentage() {
        let channel = AnalogChannel {
            name: "IR".to_string(),
            unit: "A".to_string(),
            samples: Vec::new(),
            min_value: -10.0,
            max_value: 10.0,
        };

        let result = measure_channel_rms_change(&channel, &[1.0, -1.0], &[2.0, -2.0])
            .expect("finite samples should produce RMS values");

        assert_eq!(result.baseline_rms, 1.0);
        assert_eq!(result.event_rms, 2.0);
        assert_eq!(result.delta_rms, 1.0);
        assert_eq!(result.change_percent, Some(100.0));
    }

    #[test]
    fn rms_change_does_not_invent_percentage_for_zero_baseline() {
        let channel = AnalogChannel {
            name: "IR".to_string(),
            unit: "A".to_string(),
            samples: Vec::new(),
            min_value: -10.0,
            max_value: 10.0,
        };

        let result = measure_channel_rms_change(&channel, &[0.0, 0.0], &[1.0, -1.0])
            .expect("finite samples should produce RMS values");

        assert_eq!(result.delta_rms, 1.0);
        assert_eq!(result.change_percent, None);
    }

    #[test]
    fn ripple_ratio_ignores_fundamental_only_and_detects_harmonic_residual() {
        let samples_per_cycle = 20;
        let clean_cycle = (0..samples_per_cycle)
            .map(|index| {
                let angle = 2.0 * std::f64::consts::PI * index as f64 / samples_per_cycle as f64;
                angle.cos() as f32
            })
            .collect::<Vec<_>>();
        let distorted_cycle = (0..samples_per_cycle)
            .map(|index| {
                let angle = 2.0 * std::f64::consts::PI * index as f64 / samples_per_cycle as f64;
                (angle.cos() + 0.2 * (3.0 * angle).cos()) as f32
            })
            .collect::<Vec<_>>();

        let clean_ripple = spectral_metrics_by_cycle(&clean_cycle, samples_per_cycle)
            .expect("finite cycle should be measured")[0]
            .expect("nonzero fundamental should have a ratio")
            .non_fundamental_percent;
        let distorted_ripple = spectral_metrics_by_cycle(&distorted_cycle, samples_per_cycle)
            .expect("finite cycle should be measured")[0]
            .expect("nonzero fundamental should have a ratio")
            .non_fundamental_percent;

        assert!(clean_ripple < 0.001);
        assert!((19.0..21.0).contains(&distorted_ripple));
    }

    #[test]
    fn harmonic_measurement_reports_orders_and_thd_from_selected_cycles() {
        let samples_per_cycle = 100;
        let samples = (0..samples_per_cycle * 3)
            .map(|index| {
                let angle = 2.0 * std::f64::consts::PI * (index % samples_per_cycle) as f64
                    / samples_per_cycle as f64;
                (angle.cos() + 0.1 * (2.0 * angle).cos() + 0.2 * (4.0 * angle).cos()) as f32
            })
            .collect::<Vec<_>>();

        let (harmonics, thd) = measure_harmonic_content(&samples, samples_per_cycle, &[2, 3, 4, 5])
            .expect("harmonic spectrum should be measured");

        assert!((harmonics[0].expect("2nd harmonic") - 10.0).abs() < 0.01);
        assert!(harmonics[1].expect("3rd harmonic") < 0.01);
        assert!((harmonics[2].expect("4th harmonic") - 20.0).abs() < 0.01);
        assert!((thd.expect("THD") - 500.0_f64.sqrt()).abs() < 0.02);
    }

    #[test]
    fn harmonic_measurement_leaves_zero_fundamental_unavailable() {
        let samples = vec![0.0; 100];

        let (harmonics, thd) =
            measure_harmonic_content(&samples, 100, &[2, 3]).expect("finite samples are valid");

        assert_eq!(harmonics, vec![None, None]);
        assert_eq!(thd, None);
    }

    #[test]
    fn animal_criteria_require_single_phase_ground_and_even_current_harmonics() {
        let samples_per_cycle = 100;
        let current = (0..samples_per_cycle)
            .map(|index| {
                let angle = 2.0 * std::f64::consts::PI * index as f64 / samples_per_cycle as f64;
                (angle.cos()
                    + 0.15 * (2.0 * angle).cos()
                    + 0.15 * (4.0 * angle).cos()
                    + 0.15 * (6.0 * angle).cos()) as f32
            })
            .collect::<Vec<_>>();
        let zero = vec![0.0; samples_per_cycle];
        let currents = PhaseCurrents {
            ir: &zero,
            is: &zero,
            it: &current,
            ground: &zero,
        };

        assert_eq!(
            animal_criteria_met(
                &FaultType::SinglePhaseToGround(Phase::T),
                &currents,
                1000.0,
                10.0,
                samples_per_cycle - 1,
            )
            .expect("valid harmonic data should be classified"),
            Some(true)
        );
        assert_eq!(
            animal_criteria_met(
                &FaultType::SinglePhase(Phase::T),
                &currents,
                1000.0,
                10.0,
                samples_per_cycle - 1,
            )
            .expect("valid harmonic data should be classified"),
            Some(false)
        );
    }

    #[test]
    fn animal_criteria_require_all_three_even_harmonics_above_threshold() {
        let samples_per_cycle = 100;
        let current = (0..samples_per_cycle)
            .map(|index| {
                let angle = 2.0 * std::f64::consts::PI * index as f64 / samples_per_cycle as f64;
                (angle.cos()
                    + 0.15 * (2.0 * angle).cos()
                    + 0.15 * (4.0 * angle).cos()
                    + 0.02 * (6.0 * angle).cos()) as f32
            })
            .collect::<Vec<_>>();
        let zero = vec![0.0; samples_per_cycle];
        let currents = PhaseCurrents {
            ir: &zero,
            is: &zero,
            it: &current,
            ground: &zero,
        };

        assert_eq!(
            animal_criteria_met(
                &FaultType::SinglePhaseToGround(Phase::T),
                &currents,
                1000.0,
                10.0,
                samples_per_cycle - 1,
            )
            .expect("valid harmonic data should be classified"),
            Some(false)
        );
    }

    #[test]
    fn animal_criteria_require_thd_of_at_least_twenty_percent() {
        let samples_per_cycle = 100;
        let current = (0..samples_per_cycle)
            .map(|index| {
                let angle = 2.0 * std::f64::consts::PI * index as f64 / samples_per_cycle as f64;
                (angle.cos()
                    + 0.05 * (2.0 * angle).cos()
                    + 0.05 * (4.0 * angle).cos()
                    + 0.05 * (6.0 * angle).cos()) as f32
            })
            .collect::<Vec<_>>();
        let zero = vec![0.0; samples_per_cycle];
        let currents = PhaseCurrents {
            ir: &zero,
            is: &zero,
            it: &current,
            ground: &zero,
        };

        assert_eq!(
            animal_criteria_met(
                &FaultType::SinglePhaseToGround(Phase::T),
                &currents,
                1000.0,
                10.0,
                samples_per_cycle - 1,
            )
            .expect("valid harmonic data should be classified"),
            Some(false)
        );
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
            measure_checklist_signals,
            measure_harmonics,
            analyze_record
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
