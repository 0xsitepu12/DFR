//! Fault-type classification from phase and ground current magnitudes.
//!
//! This looks only at how far each current channel rises above its normal
//! load level over one cycle before the sample of interest — it does not need
//! line parameters, unlike fault location in [`super::locate`].

use super::phasor::one_cycle_phasor;
use super::Phase;

#[derive(Debug, Clone, PartialEq)]
pub enum FaultType {
    /// No current channel rose above the excitation threshold.
    None,
    /// One phase current rose above threshold without neutral/ground current.
    SinglePhase(Phase),
    SinglePhaseToGround(Phase),
    PhaseToPhase(Phase, Phase),
    DoublePhaseToGround(Phase, Phase),
    ThreePhase,
    ThreePhaseToGround,
}

impl std::fmt::Display for FaultType {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FaultType::None => write!(f, "Tidak ada gangguan"),
            FaultType::SinglePhase(p) => {
                write!(f, "Fasa {p} saja (arus tanah di bawah ambang)")
            }
            FaultType::SinglePhaseToGround(p) => write!(f, "{p}-Tanah (1 fasa ke tanah)"),
            FaultType::PhaseToPhase(a, b) => write!(f, "{a}-{b} (antar fasa)"),
            FaultType::DoublePhaseToGround(a, b) => write!(f, "{a}-{b}-Tanah (2 fasa ke tanah)"),
            FaultType::ThreePhase => write!(f, "3 Fasa"),
            FaultType::ThreePhaseToGround => write!(f, "3 Fasa ke Tanah"),
        }
    }
}

pub struct PhaseCurrents<'a> {
    pub ir: &'a [f32],
    pub is: &'a [f32],
    pub it: &'a [f32],
    pub ground: &'a [f32],
}

/// Classify the fault type using the current magnitudes one cycle before
/// `at_sample`, relative to `nominal_current_amps`.
///
/// `excitation_ratio` is how many times above nominal a phase current must
/// rise to count as "involved" (a typical value is 1.5-2.0); `ground_ratio`
/// is the same threshold for the neutral/ground current, which normally
/// sits near zero so a lower ratio against nominal is appropriate.
pub fn classify(
    currents: &PhaseCurrents,
    sample_rate_hz: f64,
    line_frequency_hz: f64,
    at_sample: usize,
    nominal_current_amps: f64,
    excitation_ratio: f64,
    ground_ratio: f64,
) -> FaultType {
    let magnitude = |samples: &[f32]| -> f64 {
        one_cycle_phasor(samples, sample_rate_hz, line_frequency_hz, at_sample)
            .map(|p| p.magnitude())
            .unwrap_or(0.0)
    };

    let r_excited = magnitude(currents.ir) > nominal_current_amps * excitation_ratio;
    let s_excited = magnitude(currents.is) > nominal_current_amps * excitation_ratio;
    let t_excited = magnitude(currents.it) > nominal_current_amps * excitation_ratio;
    let ground_involved = magnitude(currents.ground) > nominal_current_amps * ground_ratio;

    let excited = [
        (Phase::R, r_excited),
        (Phase::S, s_excited),
        (Phase::T, t_excited),
    ];
    let involved_phases: Vec<Phase> = excited
        .into_iter()
        .filter_map(|(p, is_excited)| is_excited.then_some(p))
        .collect();

    match involved_phases.as_slice() {
        [] => FaultType::None,
        [p] if ground_involved => FaultType::SinglePhaseToGround(*p),
        [p] => FaultType::SinglePhase(*p),
        [a, b] if ground_involved => FaultType::DoublePhaseToGround(*a, *b),
        [a, b] => FaultType::PhaseToPhase(*a, *b),
        [..] if ground_involved => FaultType::ThreePhaseToGround,
        [..] => FaultType::ThreePhase,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sinusoid(amplitude: f32, samples: usize) -> Vec<f32> {
        (0..samples)
            .map(|index| {
                let angle = 2.0 * std::f64::consts::PI * index as f64 / 20.0;
                amplitude * angle.cos() as f32
            })
            .collect()
    }

    #[test]
    fn one_excited_phase_without_ground_current_is_not_labeled_ground_fault() {
        let phase = sinusoid(1000.0, 40);
        let zero = vec![0.0; 40];
        let currents = PhaseCurrents {
            ir: &phase,
            is: &zero,
            it: &zero,
            ground: &zero,
        };

        assert_eq!(
            classify(&currents, 1000.0, 50.0, 39, 500.0, 1.5, 0.3),
            FaultType::SinglePhase(Phase::R)
        );
    }

    #[test]
    fn one_excited_phase_with_ground_current_is_labeled_ground_fault() {
        let phase = sinusoid(1000.0, 40);
        let ground = sinusoid(200.0, 40);
        let zero = vec![0.0; 40];
        let currents = PhaseCurrents {
            ir: &phase,
            is: &zero,
            it: &zero,
            ground: &ground,
        };

        assert_eq!(
            classify(&currents, 1000.0, 50.0, 39, 500.0, 1.5, 0.3),
            FaultType::SinglePhaseToGround(Phase::R)
        );
    }
}
