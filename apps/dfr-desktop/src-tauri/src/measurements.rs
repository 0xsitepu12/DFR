use dfr_core::analysis::{
    classify::{FaultType, PhaseCurrents},
    Phase,
};
use dfr_core::model::AnalogChannel;
use serde::Serialize;
use std::ops::RangeInclusive;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ChecklistMetrics {
    pub(super) baseline_start_sample: usize,
    pub(super) baseline_end_sample: usize,
    pub(super) event_start_sample: usize,
    pub(super) event_end_sample: usize,
    pub(super) voltage: Vec<VoltageRmsChange>,
    pub(super) current: Vec<CurrentRmsChange>,
    pub(super) ground: ChannelRmsChange,
    pub(super) ground_fundamental_magnitude_by_cycle: Vec<Option<f64>>,
    pub(super) ground_fundamental_rms_by_cycle: Vec<Option<f64>>,
    /// Per-cycle IN fundamental RMS over the whole recording, independent of the duration
    /// markers, so the "IN risen for ≥120 ms" check sees the full disturbance.
    pub(super) ground_fundamental_rms_by_cycle_full_record: Vec<Option<f64>>,
    /// Per-cycle fundamental RMS of IR, IS and IT over the whole recording, so that check can
    /// stop counting once a pole has opened.
    pub(super) current_fundamental_rms_by_cycle_full_record: Vec<Vec<Option<f64>>>,
    /// Per-cycle fundamental RMS of VR, VS and VT over the whole recording, for the trend chart.
    pub(super) voltage_fundamental_rms_by_cycle_full_record: Vec<Vec<Option<f64>>>,
    /// Per-cycle fundamental RMS of VRS, VST and VTR from synchronized phase samples.
    pub(super) line_to_line_voltage_fundamental_rms_by_cycle_full_record: Vec<Vec<Option<f64>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ChannelRmsChange {
    pub(super) name: String,
    pub(super) unit: String,
    pub(super) baseline_rms: f64,
    pub(super) event_rms: f64,
    pub(super) delta_rms: f64,
    pub(super) change_percent: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct VoltageRmsChange {
    pub(super) name: String,
    pub(super) unit: String,
    pub(super) baseline_rms: f64,
    pub(super) event_rms: f64,
    pub(super) delta_rms: f64,
    pub(super) change_percent: Option<f64>,
    pub(super) ripple_percent: Option<f64>,
    pub(super) ripple_percent_by_cycle: Vec<Option<f64>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CurrentRmsChange {
    pub(super) name: String,
    pub(super) unit: String,
    pub(super) baseline_rms: f64,
    pub(super) event_rms: f64,
    pub(super) delta_rms: f64,
    pub(super) change_percent: Option<f64>,
    pub(super) fundamental_rms_by_cycle: Vec<Option<f64>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct HarmonicSpectrum {
    pub(super) harmonic_orders: Vec<usize>,
    pub(super) voltage: Vec<HarmonicChannel>,
    pub(super) current: Vec<HarmonicChannel>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct HarmonicChannel {
    pub(super) name: String,
    pub(super) unit: String,
    pub(super) harmonic_percent: Vec<Option<f64>>,
    pub(super) thd_percent: Option<f64>,
}

pub(super) fn measure_channel_rms_change(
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

pub(super) fn measure_voltage_rms_change(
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

pub(super) fn measure_current_rms_change(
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
pub(super) struct CycleSpectralMetrics {
    pub(super) fundamental_rms: f64,
    pub(super) non_fundamental_percent: f64,
}

pub(super) const MAX_HARMONIC_ORDER: usize = 10;

pub(super) fn measure_harmonic_content(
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

/// The phase current of a single-phase-to-ground fault; `None` for any other fault type.
pub(super) fn faulted_phase(fault_type: &FaultType) -> Option<Phase> {
    match fault_type {
        FaultType::SinglePhaseToGround(phase) => Some(*phase),
        _ => None,
    }
}

/// HEWAN: a single-phase-to-ground fault whose faulted phase current carries H2, H4 and H6
/// ≥ 3% and THD ≥ 20% over the marker range: the same range and numbers as the harmonic
/// spectrum the views show.
pub(super) fn animal_criteria_met(
    fault_type: &FaultType,
    currents: &PhaseCurrents,
    samples_per_cycle: usize,
    event: RangeInclusive<usize>,
) -> Result<Option<bool>, String> {
    let Some(phase) = faulted_phase(fault_type) else {
        return Ok(Some(false));
    };
    if samples_per_cycle == 0 {
        return Ok(None);
    }
    let phase_current = match phase {
        Phase::R => currents.ir,
        Phase::S => currents.is,
        Phase::T => currents.it,
    };
    let Some(samples) = phase_current.get(event) else {
        return Ok(None);
    };
    if samples.len() < samples_per_cycle {
        return Ok(None);
    }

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

pub(super) fn spectral_metrics_by_cycle(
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

pub(super) fn difference_fundamental_rms_by_cycle(
    first: &[f32],
    second: &[f32],
    samples_per_cycle: usize,
) -> Result<Vec<Option<f64>>, String> {
    if first.len() != second.len() {
        return Err("Jumlah sampel tegangan fasa tidak sinkron.".to_string());
    }

    let difference = first
        .iter()
        .zip(second)
        .map(|(first, second)| first - second)
        .collect::<Vec<_>>();
    Ok(spectral_metrics_by_cycle(&difference, samples_per_cycle)?
        .into_iter()
        .map(|cycle| cycle.map(|metrics| metrics.fundamental_rms))
        .collect())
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

#[cfg(test)]
mod tests {
    use super::*;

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
    fn phase_difference_rms_uses_synchronized_samples() {
        let samples_per_cycle = 100;
        let first = (0..samples_per_cycle * 2)
            .map(|index| {
                let angle = 2.0 * std::f64::consts::PI * (index % samples_per_cycle) as f64
                    / samples_per_cycle as f64;
                angle.cos() as f32
            })
            .collect::<Vec<_>>();
        let second = (0..samples_per_cycle * 2)
            .map(|index| {
                let angle = 2.0 * std::f64::consts::PI * (index % samples_per_cycle) as f64
                    / samples_per_cycle as f64;
                (angle - 2.0 * std::f64::consts::PI / 3.0).cos() as f32
            })
            .collect::<Vec<_>>();

        let rms_by_cycle = difference_fundamental_rms_by_cycle(&first, &second, samples_per_cycle)
            .expect("synchronized phase samples should produce line-to-line RMS values");
        let expected = (3.0_f64 / 2.0).sqrt();

        assert_eq!(rms_by_cycle.len(), 2);
        assert!(rms_by_cycle
            .iter()
            .all(|value| value.is_some_and(|rms| (rms - expected).abs() < 1e-5)));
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
                samples_per_cycle,
                0..=samples_per_cycle - 1,
            )
            .expect("valid harmonic data should be classified"),
            Some(true)
        );
        assert_eq!(
            animal_criteria_met(
                &FaultType::SinglePhase(Phase::T),
                &currents,
                samples_per_cycle,
                0..=samples_per_cycle - 1,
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
                samples_per_cycle,
                0..=samples_per_cycle - 1,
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
                samples_per_cycle,
                0..=samples_per_cycle - 1,
            )
            .expect("valid harmonic data should be classified"),
            Some(false)
        );
    }
}
