//! Parser for the "Carrick / iQ-Plus" DFR record format used by IDM Plus
//! devices: a `.cdf` archive containing one XML header (`CarrickData`) and
//! one binary `.dat` file.
//!
//! `.dat` layout, confirmed by inspecting real records:
//! - first, one block of little-endian `f32` per analog channel, `sample_count`
//!   values each, in physical units;
//! - then the digital channels, ordered by `ChannelNumber`: one bit per sample,
//!   least significant bit first, each channel padded to whole bytes
//!   (`ceil(sample_count / 8)` bytes per channel).
//!
//! The digital size matches the file exactly when `sample_count` is not a
//! multiple of 8 (e.g. 22 379 samples: 64 channels × 2 798 bytes), and the
//! decoded sequences follow protection logic (trip, then breaker open some
//! 30–60 ms later, then reclose).

use std::io::Read;

use serde::Deserialize;

use super::FormatError;
use crate::model::{AnalogChannel, DigitalChannel, Recording};

pub fn parse_archive(bytes: &[u8]) -> Result<Recording, FormatError> {
    let (xml, dat) = extract_archive_entries(bytes)?;
    let header: CarrickData =
        quick_xml::de::from_str(&xml).map_err(|e| FormatError::Xml(e.to_string()))?;
    build_recording(&header, &dat)
}

fn extract_archive_entries(bytes: &[u8]) -> Result<(String, Vec<u8>), FormatError> {
    let reader = std::io::Cursor::new(bytes);
    let mut archive =
        zip::ZipArchive::new(reader).map_err(|e| FormatError::Archive(e.to_string()))?;

    let mut xml_text: Option<String> = None;
    let mut dat_bytes: Option<Vec<u8>> = None;
    let mut xml_count = 0usize;
    let mut dat_count = 0usize;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| FormatError::Archive(e.to_string()))?;
        let name = entry.name().to_ascii_lowercase();
        if name.ends_with(".xml") {
            xml_count += 1;
            let mut text = String::new();
            entry.read_to_string(&mut text)?;
            xml_text = Some(text);
        } else if name.ends_with(".dat") {
            dat_count += 1;
            let mut buf = Vec::with_capacity(entry.size() as usize);
            entry.read_to_end(&mut buf)?;
            dat_bytes = Some(buf);
        }
    }

    match (xml_text, dat_bytes) {
        (Some(xml), Some(dat)) if xml_count == 1 && dat_count == 1 => Ok((xml, dat)),
        _ => Err(FormatError::UnexpectedArchiveLayout {
            xml_count,
            dat_count,
        }),
    }
}

fn si_unit_and_scale(unit: &str) -> (&str, f32) {
    match unit.trim().to_ascii_lowercase().as_str() {
        "kv" => ("V", 1_000.0),
        "ka" => ("A", 1_000.0),
        _ => (unit, 1.0),
    }
}

fn build_recording(header: &CarrickData, dat: &[u8]) -> Result<Recording, FormatError> {
    let device = header
        .device_descriptors
        .device_descriptor
        .first()
        .cloned()
        .unwrap_or_default();
    let record = &header.dfr_record_data_header;
    let channels = &record.data_descriptor.channel_descriptions;

    let sample_count = record.total_number_of_samples;
    let analog_count = channels.analog_channel.len();
    let analog_bytes = analog_count * sample_count * 4;
    let digital_stride = sample_count.div_ceil(8);

    let expected_bytes = analog_bytes + channels.digital_channel_count * digital_stride;
    if dat.len() < expected_bytes {
        return Err(FormatError::DatSizeMismatch {
            actual: dat.len(),
            expected: expected_bytes,
            analog_channels: analog_count,
            digital_channels: channels.digital_channel_count,
            samples: sample_count,
        });
    }

    let read_block_f32 = |block_index: usize| -> Vec<f32> {
        let start = block_index * sample_count * 4;
        (0..sample_count)
            .map(|s| {
                let offset = start + s * 4;
                f32::from_le_bytes(dat[offset..offset + 4].try_into().unwrap())
            })
            .collect()
    };

    let analog_channels = channels
        .analog_channel
        .iter()
        .enumerate()
        .map(|(i, ch)| {
            let (unit, scale) = si_unit_and_scale(&ch.channel_unit);
            AnalogChannel {
                name: ch.channel_name.clone(),
                unit: unit.to_string(),
                samples: read_block_f32(i)
                    .into_iter()
                    .map(|sample| sample * scale)
                    .collect(),
                min_value: ch.min_value * scale,
                max_value: ch.max_value * scale,
            }
        })
        .collect();

    let digital_data = &dat[analog_bytes..];
    let digital_channels = channels
        .digital_channel
        .iter()
        .map(|ch| {
            let start = ch.channel_number.saturating_sub(1) as usize * digital_stride;
            let states = digital_data
                .get(start..start + digital_stride)
                .map(|bits| {
                    (0..sample_count)
                        .map(|s| (bits[s / 8] >> (s % 8)) & 1 == 1)
                        .collect()
                })
                .unwrap_or_default();
            DigitalChannel {
                name: ch.channel_name.clone(),
                normal_state: ch.normal_state.unwrap_or(0) != 0,
                states,
            }
        })
        .collect();

    let trigger_offset_seconds = (record.trigger_time_seconds as f64
        + record.trigger_time_micro_seconds as f64 / 1_000_000.0)
        - (record.start_time_seconds as f64 + record.start_time_micro_seconds as f64 / 1_000_000.0);
    let trigger_sample_index =
        (trigger_offset_seconds * record.sample_rate_in_hz).round().max(0.0) as usize;
    let start_epoch_seconds_local =
        record.start_time_seconds_local as f64 + record.start_time_micro_seconds as f64 / 1_000_000.0;

    Ok(Recording {
        station_name: device.station_name,
        device_name: device.device_name,
        line_frequency_hz: device.line_frequency,
        sample_rate_hz: record.sample_rate_in_hz,
        sample_count,
        trigger_sample_index: trigger_sample_index.min(sample_count.saturating_sub(1)),
        start_epoch_seconds_local,
        analog_channels,
        digital_channels,
    })
}

// --- XML schema (only the fields this app needs) -------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct CarrickData {
    device_descriptors: DeviceDescriptors,
    #[serde(rename = "DFRRecordDataHeader")]
    dfr_record_data_header: DfrRecordDataHeader,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct DeviceDescriptors {
    device_descriptor: Vec<DeviceDescriptor>,
}

#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "PascalCase")]
struct DeviceDescriptor {
    station_name: String,
    device_name: String,
    line_frequency: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct DfrRecordDataHeader {
    #[serde(rename = "SampleRateInHz")]
    sample_rate_in_hz: f64,
    total_number_of_samples: usize,
    start_time_seconds: i64,
    start_time_seconds_local: i64,
    start_time_micro_seconds: i64,
    trigger_time_seconds: i64,
    trigger_time_micro_seconds: i64,
    data_descriptor: DataDescriptor,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct DataDescriptor {
    channel_descriptions: ChannelDescriptions,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct ChannelDescriptions {
    analog_channel: Vec<AnalogChannelXml>,
    #[serde(rename = "DigitalChannelCount")]
    digital_channel_count: usize,
    digital_channel: Vec<DigitalChannelXml>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct AnalogChannelXml {
    channel_name: String,
    channel_unit: String,
    min_value: f32,
    max_value: f32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct DigitalChannelXml {
    channel_number: u32,
    channel_name: String,
    /// The configured resting state, 0 or 1; absent in some records.
    #[serde(default)]
    normal_state: Option<u8>,
}

#[cfg(test)]
mod tests {
    use super::{
        build_recording, AnalogChannelXml, CarrickData, ChannelDescriptions, DataDescriptor,
        DeviceDescriptors, DfrRecordDataHeader, DigitalChannelXml,
    };
    use crate::format::FormatError;

    fn header(
        sample_count: usize,
        analog_channel: Vec<AnalogChannelXml>,
        digital_channel: Vec<DigitalChannelXml>,
    ) -> CarrickData {
        CarrickData {
            device_descriptors: DeviceDescriptors {
                device_descriptor: Vec::new(),
            },
            dfr_record_data_header: DfrRecordDataHeader {
                sample_rate_in_hz: 50.0,
                total_number_of_samples: sample_count,
                start_time_seconds: 0,
                start_time_seconds_local: 0,
                start_time_micro_seconds: 0,
                trigger_time_seconds: 0,
                trigger_time_micro_seconds: 0,
                data_descriptor: DataDescriptor {
                    channel_descriptions: ChannelDescriptions {
                        analog_channel,
                        digital_channel_count: digital_channel.len(),
                        digital_channel,
                    },
                },
            },
        }
    }

    fn analog(name: &str) -> AnalogChannelXml {
        AnalogChannelXml {
            channel_name: name.to_string(),
            channel_unit: "V".to_string(),
            min_value: -10.0,
            max_value: 10.0,
        }
    }

    fn digital(number: u32, name: &str, normal_state: Option<u8>) -> DigitalChannelXml {
        DigitalChannelXml {
            channel_number: number,
            channel_name: name.to_string(),
            normal_state,
        }
    }

    #[test]
    fn accepts_record_with_trailing_dat_bytes() {
        let header = header(1, vec![analog("VR TEST")], Vec::new());
        let mut dat = 3.5_f32.to_le_bytes().to_vec();
        dat.extend_from_slice(&[0xAA; 40]);

        let recording = build_recording(&header, &dat).expect("record should parse");

        assert_eq!(recording.analog_channels[0].samples, [3.5]);
    }

    #[test]
    fn normalizes_kilo_volt_and_kilo_amp_channels_to_si_units() {
        let header = header(
            2,
            vec![
                AnalogChannelXml {
                    channel_name: "VR TEST".to_string(),
                    channel_unit: "kV".to_string(),
                    min_value: -2.0,
                    max_value: 2.0,
                },
                AnalogChannelXml {
                    channel_name: "IR TEST".to_string(),
                    channel_unit: "kA".to_string(),
                    min_value: -1.0,
                    max_value: 1.0,
                },
            ],
            Vec::new(),
        );
        let dat = [1.5_f32, -2.0, 0.25, -0.5]
            .into_iter()
            .flat_map(f32::to_le_bytes)
            .collect::<Vec<_>>();

        let recording = build_recording(&header, &dat).expect("record should parse");
        let voltage = recording.analog("VR TEST").expect("voltage channel exists");
        let current = recording.analog("IR TEST").expect("current channel exists");

        assert_eq!(voltage.unit, "V");
        assert_eq!(voltage.samples, [1500.0, -2000.0]);
        assert_eq!((voltage.min_value, voltage.max_value), (-2000.0, 2000.0));
        assert_eq!(current.unit, "A");
        assert_eq!(current.samples, [250.0, -500.0]);
        assert_eq!((current.min_value, current.max_value), (-1000.0, 1000.0));
    }

    #[test]
    fn digital_channels_are_bit_streams_padded_to_whole_bytes() {
        // 10 samples: each digital channel takes 2 bytes, least significant bit first.
        let header = header(
            10,
            vec![analog("VR TEST")],
            vec![digital(2, "CB OPEN TEST", Some(1)), digital(1, "TRIP TEST", None)],
        );
        let mut dat: Vec<u8> = (0..10).flat_map(|_| 0.0_f32.to_le_bytes()).collect();
        dat.extend_from_slice(&[0b0000_0101, 0b0000_0010]); // channel 1: samples 0, 2, 9
        dat.extend_from_slice(&[0b0000_0000, 0b0000_0001]); // channel 2: sample 8

        let recording = build_recording(&header, &dat).expect("record should parse");

        let set = |name: &str| -> Vec<usize> {
            let channel = recording.digital(name).expect("channel exists");
            (0..10).filter(|&s| channel.states[s]).collect()
        };
        assert_eq!(set("TRIP TEST"), [0, 2, 9]);
        assert_eq!(set("CB OPEN TEST"), [8]);
        assert!(recording.digital("CB OPEN TEST").unwrap().normal_state);
        assert!(!recording.digital("TRIP TEST").unwrap().normal_state);
    }

    #[test]
    fn rejects_digital_data_shorter_than_its_padded_size() {
        let header = header(10, Vec::new(), vec![digital(1, "TRIP TEST", None)]);

        let result = build_recording(&header, &[0u8; 1]);

        assert!(matches!(
            result,
            Err(FormatError::DatSizeMismatch { expected: 2, .. })
        ));
    }
}
