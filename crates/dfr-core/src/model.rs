//! Domain model for a fault recording, independent of any file format.

#[derive(Debug, Clone)]
pub struct AnalogChannel {
    pub name: String,
    pub unit: String,
    /// Samples already in physical units (volts / amperes), one per time step.
    pub samples: Vec<f32>,
    /// Device-calibrated full-scale range for this channel, as recorded in
    /// the DFR header (not derived from the samples). Useful for drawing a
    /// fixed reference band on a chart.
    pub min_value: f32,
    pub max_value: f32,
}

#[derive(Debug, Clone)]
pub struct DigitalChannel {
    pub name: String,
    /// The resting state configured in the recorder (`false` when the header gives none).
    pub normal_state: bool,
    /// One boolean state per time step.
    pub states: Vec<bool>,
}

#[derive(Debug, Clone)]
pub struct Recording {
    pub station_name: String,
    pub device_name: String,
    pub line_frequency_hz: f64,
    pub sample_rate_hz: f64,
    pub sample_count: usize,
    pub trigger_sample_index: usize,
    /// Wall-clock time of sample 0, in the station's local time zone, as
    /// seconds since the Unix epoch (fractional part = sub-second). Lets
    /// callers turn a sample index into an actual clock time instead of
    /// just an offset from the start of the recording.
    pub start_epoch_seconds_local: f64,
    pub analog_channels: Vec<AnalogChannel>,
    pub digital_channels: Vec<DigitalChannel>,
}

impl Recording {
    pub fn duration_seconds(&self) -> f64 {
        self.sample_count as f64 / self.sample_rate_hz
    }

    /// Wall-clock time (station-local) of the given sample index, as
    /// seconds since the Unix epoch.
    pub fn epoch_seconds_local_at(&self, sample_index: usize) -> f64 {
        self.start_epoch_seconds_local + sample_index as f64 / self.sample_rate_hz
    }

    pub fn analog(&self, name: &str) -> Option<&AnalogChannel> {
        self.analog_channels.iter().find(|c| c.name == name)
    }

    pub fn digital(&self, name: &str) -> Option<&DigitalChannel> {
        self.digital_channels.iter().find(|c| c.name == name)
    }
}
