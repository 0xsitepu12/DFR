//! Digital (binary) channels sorted by bay and by what they report, using the vendor naming
//! convention `"<SIGNAL> <BAY NAME>"`, e.g. `"CB STATUS PHASA T SIGLI"`.

use crate::model::{DigitalChannel, Recording};

/// Shortest state the recorder must hold for a change to count. Binary inputs flicker for about
/// half a millisecond on several channels at once (e.g. when a reclose command is issued);
/// relay inputs debounce far longer than this, so such flickers are not operations.
pub const MIN_STATE_MS: f64 = 1.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignalKind {
    /// Circuit breaker (PMT) position.
    Breaker,
    Trip,
    Reclose,
    Protection,
    Teleprotection,
    Other,
}

#[derive(Debug, Clone)]
pub struct BaySignal<'a> {
    pub channel: &'a DigitalChannel,
    pub bay: String,
    /// The channel name without the bay, e.g. `"CB STATUS PHASA T"`.
    pub signal: String,
    pub kind: SignalKind,
    pub phase: Option<char>,
    /// Breakers only: whether a high state means the breaker is open.
    pub high_means_open: bool,
}

/// Every digital channel whose name ends in one of `bays`, with what it reports. Spare
/// channels ("Digital_16", "D - CH12") belong to no bay and are left out.
pub fn bay_signals<'a>(record: &'a Recording, bays: &[String]) -> Vec<BaySignal<'a>> {
    record
        .digital_channels
        .iter()
        .filter_map(|channel| {
            let name = channel.name.trim().to_ascii_uppercase();
            // The longest matching bay wins, so "LABUAN BILIK 1" is not read as "BILIK 1".
            let bay = bays
                .iter()
                .filter(|bay| {
                    let bay = bay.trim().to_ascii_uppercase();
                    name.len() > bay.len() + 1 && name.ends_with(&format!(" {bay}"))
                })
                .max_by_key(|bay| bay.trim().len())?;
            let signal = name[..name.len() - bay.trim().len() - 1].trim().to_string();
            let kind = classify(&signal);
            Some(BaySignal {
                channel,
                bay: bay.clone(),
                phase: phase_of(&signal),
                high_means_open: kind == SignalKind::Breaker && high_means_open(&signal, channel),
                signal,
                kind,
            })
        })
        .collect()
}

fn words(signal: &str) -> Vec<&str> {
    signal
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '/'))
        .filter(|word| !word.is_empty())
        .collect()
}

fn classify(signal: &str) -> SignalKind {
    let words = words(signal);
    let has = |word: &str| words.contains(&word);
    let mentions = |text: &str| signal.contains(text);

    let breaker_word = has("CB") || has("PMT");
    let breaker_alarm = ["TROUBLE", "FAIL", "ALARM", "LOCK", "SF6", "SPRING", "COIL"]
        .iter()
        .any(|text| mentions(text));
    let position = ["OPEN", "CLOSE", "STATUS", "POS", "LEPAS", "MASUK"]
        .iter()
        .any(|text| mentions(text));

    if breaker_word && position && !breaker_alarm {
        SignalKind::Breaker
    } else if has("TRIP") {
        SignalKind::Trip
    } else if has("A/R") || has("AR") || mentions("RECLOS") {
        SignalKind::Reclose
    } else if mentions("PROT") {
        SignalKind::Protection
    } else if mentions("CARRIER") || mentions("SIGNAL") || mentions("TELEPROT") || has("DTT") {
        SignalKind::Teleprotection
    } else {
        SignalKind::Other
    }
}

/// "TRIP PHASA R" → R. A phase is named after PHASA/PHASE/FASA, or stands alone as R, S or T.
fn phase_of(signal: &str) -> Option<char> {
    let words = words(signal);
    let is_phase = |word: &str| matches!(word, "R" | "S" | "T");
    words
        .windows(2)
        .find(|pair| matches!(pair[0], "PHASA" | "PHASE" | "FASA" | "PH") && is_phase(pair[1]))
        .map(|pair| pair[1])
        .or_else(|| words.iter().copied().find(|word| is_phase(word)))
        .and_then(|word| word.chars().next())
}

/// "CB OPEN" is high when open and "CB CLOSE" when closed. A plain "CB STATUS" rests at the
/// configured normal state while the breaker is in service, i.e. closed, so it is high when
/// open unless the recorder is configured to rest high.
fn high_means_open(signal: &str, channel: &DigitalChannel) -> bool {
    let opened = signal.contains("OPEN") || signal.contains("LEPAS");
    let closed = signal.contains("CLOSE") || signal.contains("MASUK");
    match (opened, closed) {
        (true, false) => true,
        (false, true) => false,
        _ => !channel.normal_state,
    }
}

/// Sample indices where the state changes and then holds for at least `min_samples`; shorter
/// flickers are ignored. A change that lasts to the end of the recording always counts.
pub fn state_changes(states: &[bool], min_samples: usize) -> Vec<usize> {
    let Some(&first) = states.first() else {
        return Vec::new();
    };
    let mut current = first;
    let mut changes = Vec::new();
    let mut index = 1;
    while index < states.len() {
        if states[index] == current {
            index += 1;
            continue;
        }
        let run_end = states[index..]
            .iter()
            .position(|&state| state == current)
            .map_or(states.len(), |offset| index + offset);
        if run_end - index >= min_samples || run_end == states.len() {
            changes.push(index);
            current = !current;
        }
        index = run_end;
    }
    changes
}

#[cfg(test)]
mod tests {
    use super::*;

    fn channel(name: &str, normal_state: bool) -> DigitalChannel {
        DigitalChannel {
            name: name.to_string(),
            normal_state,
            states: Vec::new(),
        }
    }

    fn record(channels: Vec<DigitalChannel>) -> Recording {
        Recording {
            station_name: String::new(),
            device_name: String::new(),
            line_frequency_hz: 50.0,
            sample_rate_hz: 1000.0,
            sample_count: 0,
            trigger_sample_index: 0,
            start_epoch_seconds_local: 0.0,
            analog_channels: Vec::new(),
            digital_channels: channels,
        }
    }

    #[test]
    fn sorts_channels_by_bay_kind_and_phase() {
        let record = record(vec![
            channel("CB STATUS PHASA T SIGLI", false),
            channel("CB OPEN PHASA R LABUAN BILIK 1", false),
            channel("CB TROUBLE SIGLI", false),
            channel("TRIP PHASA S SIGLI", false),
            channel("A/R CLOSE SIGLI", false),
            channel("AR IN PROGRESS LABUAN BILIK 1", false),
            channel("MAIN PROT OPRTD LABUAN BILIK 1", false),
            channel("CARRIER SEND LABUAN BILIK 1", false),
            channel("SIGNAL RECEIVE SIGLI", false),
            channel("DTT SIGLI", false),
            channel("Digital_16", false),
        ]);
        let bays = ["SIGLI", "LABUAN BILIK 1", "BILIK 1"].map(String::from);

        let signals = bay_signals(&record, &bays);
        let summary: Vec<_> = signals
            .iter()
            .map(|signal| (signal.channel.name.as_str(), signal.bay.as_str(), signal.kind, signal.phase))
            .collect();

        use SignalKind::*;
        assert_eq!(
            summary,
            [
                ("CB STATUS PHASA T SIGLI", "SIGLI", Breaker, Some('T')),
                ("CB OPEN PHASA R LABUAN BILIK 1", "LABUAN BILIK 1", Breaker, Some('R')),
                ("CB TROUBLE SIGLI", "SIGLI", Other, None),
                ("TRIP PHASA S SIGLI", "SIGLI", Trip, Some('S')),
                ("A/R CLOSE SIGLI", "SIGLI", Reclose, None),
                ("AR IN PROGRESS LABUAN BILIK 1", "LABUAN BILIK 1", Reclose, None),
                ("MAIN PROT OPRTD LABUAN BILIK 1", "LABUAN BILIK 1", Protection, None),
                ("CARRIER SEND LABUAN BILIK 1", "LABUAN BILIK 1", Teleprotection, None),
                ("SIGNAL RECEIVE SIGLI", "SIGLI", Teleprotection, None),
                ("DTT SIGLI", "SIGLI", Teleprotection, None),
            ]
        );
        assert_eq!(signals[0].signal, "CB STATUS PHASA T");
    }

    #[test]
    fn breaker_polarity_follows_the_name_then_the_normal_state() {
        let record = record(vec![
            channel("CB OPEN R BAY", true),
            channel("CB CLOSE R BAY", false),
            channel("CB STATUS R BAY", false),
            channel("PMT STATUS S BAY", true),
        ]);
        let open: Vec<bool> = bay_signals(&record, &["BAY".to_string()])
            .iter()
            .map(|signal| signal.high_means_open)
            .collect();

        assert_eq!(open, [true, false, true, false]);
    }

    #[test]
    fn state_changes_ignore_flickers_shorter_than_the_minimum() {
        // 0 0 1 0 0 1 1 1 1 0 : the single-sample pulse at 2 is a flicker.
        let states = [false, false, true, false, false, true, true, true, true, false];

        assert_eq!(state_changes(&states, 2), [5, 9]);
        assert_eq!(state_changes(&states, 1), [2, 3, 5, 9]);
        assert!(state_changes(&[], 2).is_empty());
        assert!(state_changes(&[true, true], 2).is_empty());
    }

    #[test]
    fn a_short_gap_inside_an_operation_does_not_split_it() {
        // Rise, flicker low for one sample, stay high: one change.
        let states = [false, true, true, false, true, true, true];

        assert_eq!(state_changes(&states, 2), [1]);
    }
}
