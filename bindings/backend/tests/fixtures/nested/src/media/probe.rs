use super::Codec;
use crate::library::{self, shelf::Shelf};

#[derive(serde::Serialize)]
pub struct Probe {
    pub codec: Codec,
    pub shelf: Shelf,
    pub kind: library::Kind,
}
