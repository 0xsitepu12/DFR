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
    let mut by_feeder: BTreeMap<String, [Option<String>; 7]> = BTreeMap::new();

    for channel in &record.analog_channels {
        let Some((prefix_index, feeder_name)) = split_known_prefix(&channel.name) else {
            continue;
        };
        by_feeder
            .entry(feeder_name)
            .or_default()[prefix_index] = Some(channel.name.clone());
    }

    by_feeder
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
