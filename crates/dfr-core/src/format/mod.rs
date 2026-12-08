pub mod carrick;

#[derive(Debug, thiserror::Error)]
pub enum FormatError {
    #[error("archive error: {0}")]
    Archive(String),
    #[error("expected one .xml and one .dat entry inside the record archive, found xml={xml_count} dat={dat_count}")]
    UnexpectedArchiveLayout { xml_count: usize, dat_count: usize },
    #[error("xml parse error: {0}")]
    Xml(String),
    #[error("dat file is too small: {actual} bytes, expected at least {expected} bytes ({analog_channels} analog channels x {samples} samples x 4 bytes, then {digital_channels} digital channels x {samples} bits padded to whole bytes)")]
    DatSizeMismatch {
        actual: usize,
        expected: usize,
        analog_channels: usize,
        digital_channels: usize,
        samples: usize,
    },
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}
