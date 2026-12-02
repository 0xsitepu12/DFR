//! Parser for the "Carrick / iQ-Plus" DFR record format used by IDM Plus
//! devices: a `.cdf` archive containing one XML header (`CarrickData`) and
//! one binary `.dat` file.
//!
//! `.dat` layout, confirmed by inspecting a real record: channel-major
//! blocks of little-endian `f32`, `sample_count` values per block.
//! The first `AnalogChannelCount` blocks are analog samples in physical
//! units. The remaining blocks pack `DigitalChannelCount` boolean states as
//! bitmasks, 32 channels per block, ordered by `ChannelNumber`.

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
    let digital_block_count = channels.digital_channel_count.div_ceil(32);
    let total_blocks = analog_count + digital_block_count;

    let expected_bytes = total_blocks * sample_count * 4;
    if dat.len() < expected_bytes {
        return Err(FormatError::DatSizeMismatch {
            actual: dat.len(),
            expected: expected_bytes,
            channels: total_blocks,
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
    let read_block_u32 = |block_index: usize| -> Vec<u32> {
        let start = block_index * sample_count * 4;
        (0..sample_count)
            .map(|s| {
                let offset = start + s * 4;
                u32::from_le_bytes(dat[offset..offset + 4].try_into().unwrap())
            })
            .collect()
    };

    let analog_channels = channels
        .analog_channel
        .iter()
        .enumerate()
        .map(|(i, ch)| AnalogChannel {
            name: ch.channel_name.clone(),
            unit: ch.channel_unit.clone(),
            samples: read_block_f32(i),
            min_value: ch.min_value,
            max_value: ch.max_value,
        })
        .collect();

    let digital_blocks: Vec<Vec<u32>> = (0..digital_block_count)
        .map(|b| read_block_u32(analog_count + b))
        .collect();

    let digital_channels = channels
        .digital_channel
        .iter()
        .map(|ch| {
            let zero_based = ch.channel_number.saturating_sub(1) as usize;
            let block = zero_based / 32;
            let bit = zero_based % 32;
            let states = digital_blocks
                .get(block)
                .map(|values| values.iter().map(|v| (v >> bit) & 1 == 1).collect())
                .unwrap_or_default();
            DigitalChannel {
                name: ch.channel_name.clone(),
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
}

#[cfg(test)]
mod tests {
    use super::{
        build_recording, AnalogChannelXml, CarrickData, ChannelDescriptions, DataDescriptor,
        DeviceDescriptors, DfrRecordDataHeader,
    };

    #[test]
    fn accepts_record_with_trailing_dat_bytes() {
        let header = CarrickData {
            device_descriptors: DeviceDescriptors {
                device_descriptor: Vec::new(),
            },
            dfr_record_data_header: DfrRecordDataHeader {
                sample_rate_in_hz: 50.0,
                total_number_of_samples: 1,
                start_time_seconds: 0,
                start_time_seconds_local: 0,
                start_time_micro_seconds: 0,
                trigger_time_seconds: 0,
                trigger_time_micro_seconds: 0,
                data_descriptor: DataDescriptor {
                    channel_descriptions: ChannelDescriptions {
                        analog_channel: vec![AnalogChannelXml {
                            channel_name: "VR TEST".to_string(),
                            channel_unit: "V".to_string(),
                            min_value: -10.0,
                            max_value: 10.0,
                        }],
                        digital_channel_count: 0,
                        digital_channel: Vec::new(),
                    },
                },
            },
        };
        let mut dat = 3.5_f32.to_le_bytes().to_vec();
        dat.extend_from_slice(&[0xAA; 40]);

        let recording = build_recording(&header, &dat).expect("record should parse");

        assert_eq!(recording.analog_channels[0].samples, [3.5]);
    }
}
