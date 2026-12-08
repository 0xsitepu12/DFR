pub mod analysis;
pub mod digital;
pub mod feeder;
pub mod format;
pub mod model;

pub use model::Recording;

/// Load a Carrick/iQ-Plus DFR record from the raw bytes of its `.zip`
/// (a.k.a. `.cdf`) archive.
pub fn load_record(zip_bytes: &[u8]) -> Result<Recording, format::FormatError> {
    format::carrick::parse_archive(zip_bytes)
}
