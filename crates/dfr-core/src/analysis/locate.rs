//! Single-ended fault location by the simple reactance method: the
//! apparent impedance seen from this end (V_loop / I_loop) has an
//! imaginary part roughly proportional to the distance to the fault, scaled
//! by the line's positive-sequence reactance per kilometre.
//!
//! This is a first-order estimate. It does not apply a zero-sequence
//! compensation factor for ground faults, so results for
//! [`FaultType::SinglePhaseToGround`] and the other ground-involved
//! variants are only as accurate as that simplification allows — treat the
//! output as a starting point for a line-crew search window, not a final
//! figure.

use super::classify::FaultType;
use super::phasor::{divide, one_cycle_phasor, Phasor};
use super::Phase;

#[derive(Debug, Clone, Copy)]
pub struct LineParameters {
    pub length_km: f64,
    /// Positive-sequence reactance of the line, in ohms per kilometre.
    pub x1_ohm_per_km: f64,
}

pub struct FaultLoopInputs<'a> {
    pub vr: &'a [f32],
    pub vs: &'a [f32],
    pub vt: &'a [f32],
    pub ir: &'a [f32],
    pub is: &'a [f32],
    pub it: &'a [f32],
}

#[derive(Debug, Clone, Copy)]
pub struct LocateResult {
    pub distance_km: f64,
    pub percent_of_line: f64,
    /// True when the estimated distance falls outside [0, length_km],
    /// which usually means the fault is beyond this line section or the
    /// loop selection / line parameters are off.
    pub outside_line: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum LocateError {
    #[error("not enough samples before the analysis point to measure one full cycle")]
    InsufficientSamples,
    #[error("fault type has no current/voltage involvement to locate (FaultType::None)")]
    NoFault,
    #[error("single-phase current is elevated without ground current; fault loop is unconfirmed")]
    UnconfirmedFaultLoop,
}

pub fn locate(
    fault_type: &FaultType,
    inputs: &FaultLoopInputs,
    sample_rate_hz: f64,
    line_frequency_hz: f64,
    at_sample: usize,
    line: &LineParameters,
) -> Result<LocateResult, LocateError> {
    let phasor_of = |samples: &[f32]| -> Option<Phasor> {
        one_cycle_phasor(samples, sample_rate_hz, line_frequency_hz, at_sample)
    };
    let voltage_of = |p: Phase| -> &[f32] {
        match p {
            Phase::R => inputs.vr,
            Phase::S => inputs.vs,
            Phase::T => inputs.vt,
        }
    };
    let current_of = |p: Phase| -> &[f32] {
        match p {
            Phase::R => inputs.ir,
            Phase::S => inputs.is,
            Phase::T => inputs.it,
        }
    };

    let (v_loop, i_loop) = match fault_type {
        FaultType::None => return Err(LocateError::NoFault),
        FaultType::SinglePhase(_) => return Err(LocateError::UnconfirmedFaultLoop),
        FaultType::SinglePhaseToGround(p) => (voltage_of(*p), current_of(*p)),
        FaultType::ThreePhase | FaultType::ThreePhaseToGround => {
            (voltage_of(Phase::R), current_of(Phase::R))
        }
        FaultType::PhaseToPhase(a, b) | FaultType::DoublePhaseToGround(a, b) => {
            let v = phasor_of(voltage_of(*a))
                .zip(phasor_of(voltage_of(*b)))
                .map(|(va, vb)| va - vb);
            let i = phasor_of(current_of(*a))
                .zip(phasor_of(current_of(*b)))
                .map(|(ia, ib)| ia - ib);
            return finish(v, i, line);
        }
    };

    finish(phasor_of(v_loop), phasor_of(i_loop), line)
}

fn finish(
    v: Option<Phasor>,
    i: Option<Phasor>,
    line: &LineParameters,
) -> Result<LocateResult, LocateError> {
    let (v, i) = v.zip(i).ok_or(LocateError::InsufficientSamples)?;
    if [v.re, v.im, i.re, i.im, line.length_km, line.x1_ohm_per_km]
        .iter()
        .any(|value| !value.is_finite())
        || i.re.hypot(i.im) <= f64::EPSILON
        || line.length_km <= 0.0
        || line.x1_ohm_per_km <= 0.0
    {
        return Err(LocateError::InsufficientSamples);
    }

    let z_apparent = divide(v, i);
    let distance_km = z_apparent.im / line.x1_ohm_per_km;
    let percent_of_line = distance_km / line.length_km * 100.0;
    if !distance_km.is_finite() || !percent_of_line.is_finite() {
        return Err(LocateError::InsufficientSamples);
    }
    let outside_line = distance_km < 0.0 || distance_km > line.length_km;

    Ok(LocateResult {
        distance_km,
        percent_of_line,
        outside_line,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn does_not_estimate_location_for_unconfirmed_single_phase_fault_loop() {
        let empty = [];
        let inputs = FaultLoopInputs {
            vr: &empty,
            vs: &empty,
            vt: &empty,
            ir: &empty,
            is: &empty,
            it: &empty,
        };
        let result = locate(
            &FaultType::SinglePhase(Phase::R),
            &inputs,
            1000.0,
            50.0,
            39,
            &LineParameters {
                length_km: 100.0,
                x1_ohm_per_km: 0.4,
            },
        );

        assert!(matches!(result, Err(LocateError::UnconfirmedFaultLoop)));
    }

    #[test]
    fn zero_current_phasor_returns_insufficient_samples() {
        let voltage = (0..20)
            .map(|index| (2.0 * std::f64::consts::PI * index as f64 / 20.0).cos() as f32)
            .collect::<Vec<_>>();
        let zero_current = vec![0.0; 20];
        let inputs = FaultLoopInputs {
            vr: &voltage,
            vs: &voltage,
            vt: &voltage,
            ir: &zero_current,
            is: &zero_current,
            it: &zero_current,
        };
        let line = LineParameters {
            length_km: 100.0,
            x1_ohm_per_km: 0.4,
        };

        let result = locate(
            &FaultType::SinglePhaseToGround(Phase::R),
            &inputs,
            1000.0,
            50.0,
            19,
            &line,
        );

        assert!(matches!(result, Err(LocateError::InsufficientSamples)));
    }

    #[test]
    fn non_finite_phasor_returns_insufficient_samples() {
        let invalid_voltage = vec![f32::NAN; 20];
        let current = (0..20)
            .map(|index| (2.0 * std::f64::consts::PI * index as f64 / 20.0).cos() as f32)
            .collect::<Vec<_>>();
        let inputs = FaultLoopInputs {
            vr: &invalid_voltage,
            vs: &current,
            vt: &current,
            ir: &current,
            is: &current,
            it: &current,
        };
        let line = LineParameters {
            length_km: 100.0,
            x1_ohm_per_km: 0.4,
        };

        let result = locate(
            &FaultType::SinglePhaseToGround(Phase::R),
            &inputs,
            1000.0,
            50.0,
            19,
            &line,
        );

        assert!(matches!(result, Err(LocateError::InsufficientSamples)));
    }
}
