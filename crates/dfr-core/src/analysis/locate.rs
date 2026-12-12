//! Single-ended fault location by the simple reactance method: the
//! apparent impedance seen from this end (V_loop / I_loop) has an
//! imaginary part roughly proportional to the distance to the fault, scaled
//! by the line's positive-sequence reactance per kilometre.
//!
//! A phase-to-ground loop also carries the zero-sequence impedance, so its
//! current is compensated with the residual current, as distance relays do:
//! `I_loop = I_phase + k0 · (I_R + I_S + I_T)`, with
//! `k0 = (X0 − X1) / (3 · X1)` from the line's reactances. Phase-to-phase and
//! three-phase loops need no compensation.
//!
//! This is still a first-order estimate: resistance is neglected (k0 is real),
//! and fault resistance with load flow from the far end tilts the reactance.
//! Treat the output as a starting point for a line-crew search window, not a
//! final figure.

use super::classify::FaultType;
use super::phasor::{divide, one_cycle_phasor, Phasor};
use super::Phase;

#[derive(Debug, Clone, Copy)]
pub struct LineParameters {
    pub length_km: f64,
    /// Positive-sequence reactance of the line, in ohms per kilometre.
    pub x1_ohm_per_km: f64,
    /// Zero-sequence reactance of the line, in ohms per kilometre. Equal to
    /// `x1_ohm_per_km` it turns the ground-loop compensation off.
    pub x0_ohm_per_km: f64,
}

impl LineParameters {
    /// Residual compensation factor `k0 = (X0 − X1) / (3 · X1)`, from
    /// reactances only because the reactance method neglects resistance.
    pub fn residual_compensation(&self) -> f64 {
        (self.x0_ohm_per_km - self.x1_ohm_per_km) / (3.0 * self.x1_ohm_per_km)
    }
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
    /// The k0 applied, for a phase-to-ground loop; `None` for loops that need
    /// no compensation.
    pub residual_compensation: Option<f64>,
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

    match fault_type {
        FaultType::None => Err(LocateError::NoFault),
        FaultType::SinglePhase(_) => Err(LocateError::UnconfirmedFaultLoop),
        FaultType::SinglePhaseToGround(p) => {
            let k0 = line.residual_compensation();
            let residual = phasor_of(inputs.ir)
                .zip(phasor_of(inputs.is))
                .zip(phasor_of(inputs.it))
                .map(|((ir, is), it)| ir + is + it);
            let i = phasor_of(current_of(*p))
                .zip(residual)
                .map(|(phase, residual)| phase + residual * k0);
            finish(phasor_of(voltage_of(*p)), i, line, Some(k0))
        }
        FaultType::ThreePhase | FaultType::ThreePhaseToGround => finish(
            phasor_of(voltage_of(Phase::R)),
            phasor_of(current_of(Phase::R)),
            line,
            None,
        ),
        FaultType::PhaseToPhase(a, b) | FaultType::DoublePhaseToGround(a, b) => {
            let v = phasor_of(voltage_of(*a))
                .zip(phasor_of(voltage_of(*b)))
                .map(|(va, vb)| va - vb);
            let i = phasor_of(current_of(*a))
                .zip(phasor_of(current_of(*b)))
                .map(|(ia, ib)| ia - ib);
            finish(v, i, line, None)
        }
    }
}

fn finish(
    v: Option<Phasor>,
    i: Option<Phasor>,
    line: &LineParameters,
    residual_compensation: Option<f64>,
) -> Result<LocateResult, LocateError> {
    let (v, i) = v.zip(i).ok_or(LocateError::InsufficientSamples)?;
    if [v.re, v.im, i.re, i.im, line.length_km, line.x1_ohm_per_km, line.x0_ohm_per_km]
        .iter()
        .any(|value| !value.is_finite())
        || i.re.hypot(i.im) <= f64::EPSILON
        || line.length_km <= 0.0
        || line.x1_ohm_per_km <= 0.0
        || line.x0_ohm_per_km <= 0.0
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
        residual_compensation,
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
                x0_ohm_per_km: 1.2,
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
            x0_ohm_per_km: 1.2,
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
            x0_ohm_per_km: 1.2,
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

    const FS: f64 = 1000.0;
    const F: f64 = 50.0;
    const N: usize = 40;

    /// Samples of `magnitude · cos(ωt + angle)`, which the DFT reads back as
    /// the phasor `magnitude ∠ angle`.
    fn wave(magnitude: f64, angle_deg: f64) -> Vec<f32> {
        let angle = angle_deg.to_radians();
        (0..N)
            .map(|index| {
                let t = index as f64 / FS;
                (magnitude * (2.0 * std::f64::consts::PI * F * t + angle).cos()) as f32
            })
            .collect()
    }

    fn polar(magnitude: f64, angle_deg: f64) -> Phasor {
        let angle = angle_deg.to_radians();
        Phasor {
            re: magnitude * angle.cos(),
            im: magnitude * angle.sin(),
        }
    }

    /// Voltage at the relay for a bolted R-ground fault `m` km away on a
    /// purely reactive line: V_R = j·X1·m·(I_R + k0·I_E).
    fn ground_fault_voltage(line: &LineParameters, m: f64, ir: Phasor, ie: Phasor) -> Phasor {
        let loop_current = ir + ie * line.residual_compensation();
        let x = line.x1_ohm_per_km * m;
        Phasor {
            re: -x * loop_current.im,
            im: x * loop_current.re,
        }
    }

    fn locate_ground_fault(
        line: &LineParameters,
        m: f64,
        ir: Phasor,
        is: Phasor,
        it: Phasor,
    ) -> LocateResult {
        let v = ground_fault_voltage(line, m, ir, ir + is + it);
        let (vr, irw, isw, itw) = (
            wave(v.magnitude(), v.angle_rad().to_degrees()),
            wave(ir.magnitude(), ir.angle_rad().to_degrees()),
            wave(is.magnitude(), is.angle_rad().to_degrees()),
            wave(it.magnitude(), it.angle_rad().to_degrees()),
        );
        let healthy = wave(57_000.0, -120.0);
        let inputs = FaultLoopInputs {
            vr: &vr,
            vs: &healthy,
            vt: &healthy,
            ir: &irw,
            is: &isw,
            it: &itw,
        };
        locate(
            &FaultType::SinglePhaseToGround(Phase::R),
            &inputs,
            FS,
            F,
            N - 1,
            line,
        )
        .expect("ground fault should locate")
    }

    #[test]
    fn residual_compensation_from_reactances() {
        let line = LineParameters {
            length_km: 100.0,
            x1_ohm_per_km: 0.4,
            x0_ohm_per_km: 1.2,
        };
        assert!((line.residual_compensation() - 2.0 / 3.0).abs() < 1e-12);

        let flat = LineParameters {
            x0_ohm_per_km: 0.4,
            ..line
        };
        assert_eq!(flat.residual_compensation(), 0.0);
    }

    #[test]
    fn compensated_ground_loop_finds_the_fault_distance() {
        let line = LineParameters {
            length_km: 100.0,
            x1_ohm_per_km: 0.4,
            x0_ohm_per_km: 1.2,
        };
        let fault = polar(4000.0, -80.0);
        let zero = Phasor { re: 0.0, im: 0.0 };

        let result = locate_ground_fault(&line, 30.0, fault, zero, zero);

        assert!((result.distance_km - 30.0).abs() < 1e-3, "{}", result.distance_km);
        assert!((result.percent_of_line - 30.0).abs() < 1e-3);
        assert!(!result.outside_line);
        assert_eq!(result.residual_compensation, Some(line.residual_compensation()));
    }

    #[test]
    fn compensation_holds_with_load_in_the_healthy_phases() {
        let line = LineParameters {
            length_km: 80.0,
            x1_ohm_per_km: 0.38,
            x0_ohm_per_km: 1.15,
        };
        // Fault current on R on top of a balanced load in all three phases.
        let load = 300.0;
        let ir = polar(3500.0, -78.0) + polar(load, -20.0);
        let is = polar(load, -140.0);
        let it = polar(load, 100.0);

        let result = locate_ground_fault(&line, 52.0, ir, is, it);

        assert!((result.distance_km - 52.0).abs() < 1e-3, "{}", result.distance_km);
    }

    #[test]
    fn without_compensation_the_ground_loop_reads_long() {
        // A fault 30 km out, located with k0 = 0 (X0 = X1): the loop sees the
        // zero-sequence drop as extra distance, m · (1 + k0) when I_R = I_E.
        let real = LineParameters {
            length_km: 100.0,
            x1_ohm_per_km: 0.4,
            x0_ohm_per_km: 1.2,
        };
        let fault = polar(4000.0, -80.0);
        let zero = Phasor { re: 0.0, im: 0.0 };
        let v = ground_fault_voltage(&real, 30.0, fault, fault);
        let vr = wave(v.magnitude(), v.angle_rad().to_degrees());
        let ir = wave(fault.magnitude(), fault.angle_rad().to_degrees());
        let none = wave(zero.magnitude(), 0.0);
        let healthy = wave(57_000.0, -120.0);
        let inputs = FaultLoopInputs {
            vr: &vr,
            vs: &healthy,
            vt: &healthy,
            ir: &ir,
            is: &none,
            it: &none,
        };
        let uncompensated = LineParameters {
            x0_ohm_per_km: 0.4,
            ..real
        };

        let result = locate(
            &FaultType::SinglePhaseToGround(Phase::R),
            &inputs,
            FS,
            F,
            N - 1,
            &uncompensated,
        )
        .expect("ground fault should locate");

        let expected = 30.0 * (1.0 + real.residual_compensation());
        assert!((result.distance_km - expected).abs() < 1e-3, "{}", result.distance_km);
    }

    #[test]
    fn phase_to_phase_loop_carries_no_compensation() {
        let line = LineParameters {
            length_km: 100.0,
            x1_ohm_per_km: 0.4,
            x0_ohm_per_km: 1.2,
        };
        // R-S fault 40 km out: V_R − V_S = j·X1·m·(I_R − I_S).
        let ir = polar(3000.0, -80.0);
        let is = polar(3000.0, 100.0);
        let delta_i = ir - is;
        let x = line.x1_ohm_per_km * 40.0;
        let delta_v = Phasor {
            re: -x * delta_i.im,
            im: x * delta_i.re,
        };
        let vs = polar(30_000.0, -120.0);
        let vr = delta_v + vs;
        let samples = |p: Phasor| wave(p.magnitude(), p.angle_rad().to_degrees());
        let (vrw, vsw, vtw) = (samples(vr), samples(vs), samples(polar(57_000.0, 120.0)));
        let (irw, isw, itw) = (samples(ir), samples(is), wave(0.0, 0.0));
        let inputs = FaultLoopInputs {
            vr: &vrw,
            vs: &vsw,
            vt: &vtw,
            ir: &irw,
            is: &isw,
            it: &itw,
        };

        let result = locate(
            &FaultType::PhaseToPhase(Phase::R, Phase::S),
            &inputs,
            FS,
            F,
            N - 1,
            &line,
        )
        .expect("phase-to-phase fault should locate");

        assert!((result.distance_km - 40.0).abs() < 1e-3, "{}", result.distance_km);
        assert_eq!(result.residual_compensation, None);
    }
}
