//! Fundamental-frequency phasor estimation via a full-cycle discrete
//! Fourier transform, the standard technique protection relays use to turn
//! raw ADC samples into a magnitude/angle pair.

#[derive(Debug, Clone, Copy)]
pub struct Phasor {
    pub re: f64,
    pub im: f64,
}

impl Phasor {
    pub fn magnitude(&self) -> f64 {
        (self.re * self.re + self.im * self.im).sqrt()
    }

    pub fn angle_rad(&self) -> f64 {
        self.im.atan2(self.re)
    }
}

impl std::ops::Sub for Phasor {
    type Output = Phasor;
    fn sub(self, rhs: Phasor) -> Phasor {
        Phasor {
            re: self.re - rhs.re,
            im: self.im - rhs.im,
        }
    }
}

impl std::ops::Add for Phasor {
    type Output = Phasor;
    fn add(self, rhs: Phasor) -> Phasor {
        Phasor {
            re: self.re + rhs.re,
            im: self.im + rhs.im,
        }
    }
}

impl std::ops::Mul<f64> for Phasor {
    type Output = Phasor;
    fn mul(self, k: f64) -> Phasor {
        Phasor {
            re: self.re * k,
            im: self.im * k,
        }
    }
}

/// Divide two phasors (complex division), used to turn V and I phasors into
/// an apparent impedance.
pub fn divide(a: Phasor, b: Phasor) -> Phasor {
    let denom = b.re * b.re + b.im * b.im;
    Phasor {
        re: (a.re * b.re + a.im * b.im) / denom,
        im: (a.im * b.re - a.re * b.im) / denom,
    }
}

/// Estimate the phasor of `samples` at `freq_hz`, using one full cycle of
/// data ending at `end_index` (inclusive). Returns `None` if there are not
/// enough samples before `end_index` to cover a full cycle.
pub fn one_cycle_phasor(
    samples: &[f32],
    sample_rate_hz: f64,
    freq_hz: f64,
    end_index: usize,
) -> Option<Phasor> {
    let samples_per_cycle = (sample_rate_hz / freq_hz).round() as usize;
    if samples_per_cycle == 0 || end_index + 1 < samples_per_cycle {
        return None;
    }
    let start_index = end_index + 1 - samples_per_cycle;

    let mut re = 0.0;
    let mut im = 0.0;
    for (n, &x) in samples[start_index..=end_index].iter().enumerate() {
        let theta = 2.0 * std::f64::consts::PI * n as f64 / samples_per_cycle as f64;
        re += x as f64 * theta.cos();
        im -= x as f64 * theta.sin();
    }
    let scale = 2.0 / samples_per_cycle as f64;
    Some(Phasor {
        re: re * scale,
        im: im * scale,
    })
}
