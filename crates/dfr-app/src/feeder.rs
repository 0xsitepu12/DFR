//! Groups a recording's analog channels into feeders (one feeder = one
//! transmission line bay), by the vendor's naming convention of
//! `"<PREFIX> <FEEDER NAME>"`, e.g. `"VR LABUAN BILIK 1"`.

use std::collections::BTreeMap;

use dfr_core::Recording;

#[derive(Debug, Clone)]
pub struct Feeder {
    pub name: String,
    pub vr: String,
    pub vs: String,
    pub vt: String,
    pub ir: String,
    pub is: String,
    pub it: String,
    pub ground: String,
}

const PREFIXES: [&str; 7] = ["VR", "VS", "VT", "IR", "IS", "IT", "IN"];

pub fn detect_feeders(record: &Recording) -> Vec<Feeder> {
    group_channels(record)
        .into_iter()
        .filter_map(|(name, slots)| {
            let [vr, vs, vt, ir, is, it, ground] = slots;
            Some(Feeder {
                name,
                vr: vr?,
                vs: vs?,
                vt: vt?,
                ir: ir?,
                is: is?,
                it: it?,
                ground: ground?,
            })
        })
        .collect()
}

pub fn incomplete_feeders(record: &Recording) -> Vec<(String, Vec<&'static str>)> {
    group_channels(record)
        .into_iter()
        .filter_map(|(name, slots)| {
            let missing = PREFIXES
                .iter()
                .enumerate()
                .filter_map(|(index, prefix)| slots[index].is_none().then_some(*prefix))
                .collect::<Vec<_>>();
            (!missing.is_empty()).then_some((name, missing))
        })
        .collect()
}

fn group_channels(record: &Recording) -> BTreeMap<String, [Option<String>; 7]> {
    let mut by_feeder: BTreeMap<String, [Option<String>; 7]> = BTreeMap::new();
    for channel in &record.analog_channels {
        let Some((prefix_index, feeder_name)) = split_known_prefix(&channel.name) else {
            continue;
        };
        by_feeder.entry(feeder_name).or_default()[prefix_index] = Some(channel.name.clone());
    }
    by_feeder
}

fn split_known_prefix(channel_name: &str) -> Option<(usize, String)> {
    for (index, prefix) in PREFIXES.iter().enumerate() {
        if let Some(rest) = channel_name.strip_prefix(prefix) {
            if let Some(feeder_name) = rest.strip_prefix(' ') {
                return Some((index, feeder_name.to_string()));
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use dfr_core::model::{AnalogChannel, DigitalChannel};

    fn recording(channel_names: &[&str]) -> Recording {
        Recording {
            station_name: String::new(),
            device_name: String::new(),
            line_frequency_hz: 50.0,
            sample_rate_hz: 1000.0,
            sample_count: 0,
            trigger_sample_index: 0,
            start_epoch_seconds_local: 0.0,
            analog_channels: channel_names
                .iter()
                .map(|name| AnalogChannel {
                    name: (*name).to_string(),
                    unit: String::new(),
                    samples: Vec::new(),
                    min_value: 0.0,
                    max_value: 0.0,
                })
                .collect(),
            digital_channels: Vec::<DigitalChannel>::new(),
        }
    }

    #[test]
    fn incomplete_feeders_report_missing_channel_prefixes() {
        let record = recording(&["VR Bay 1", "IR Bay 1", "IN Bay 1"]);

        assert_eq!(
            incomplete_feeders(&record),
            vec![("Bay 1".to_string(), vec!["VS", "VT", "IS", "IT"])]
        );
        assert!(detect_feeders(&record).is_empty());
    }

    #[test]
    fn complete_feeders_are_not_reported_as_incomplete() {
        let record = recording(&[
            "VR Bay 1", "VS Bay 1", "VT Bay 1", "IR Bay 1", "IS Bay 1", "IT Bay 1", "IN Bay 1",
        ]);

        assert!(incomplete_feeders(&record).is_empty());
        assert_eq!(detect_feeders(&record).len(), 1);
    }
}
