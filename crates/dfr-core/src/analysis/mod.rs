pub mod classify;
pub mod locate;
pub mod phasor;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    R,
    S,
    T,
}

impl std::fmt::Display for Phase {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Phase::R => write!(f, "R"),
            Phase::S => write!(f, "S"),
            Phase::T => write!(f, "T"),
        }
    }
}
