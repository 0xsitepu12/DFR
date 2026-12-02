//! User-entered line parameters needed for fault location. The recording
//! itself has no notion of line length or impedance, so these always come
//! from the operator.

use dfr_core::analysis::locate::LineParameters;

#[derive(Debug, Clone, Copy)]
pub struct LineParamsInput {
    pub length_km: f64,
    pub x1_ohm_per_km: f64,
    pub nominal_current_amps: f64,
}

impl Default for LineParamsInput {
    fn default() -> Self {
        Self {
            length_km: 100.0,
            x1_ohm_per_km: 0.4,
            nominal_current_amps: 500.0,
        }
    }
}

impl LineParamsInput {
    pub fn as_line_parameters(&self) -> LineParameters {
        LineParameters {
            length_km: self.length_km,
            x1_ohm_per_km: self.x1_ohm_per_km,
        }
    }
}
