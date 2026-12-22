#[derive(Debug)]
pub struct Failure;

impl serde::Serialize for Failure {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str("failure")
    }
}

pub type Result<T> = std::result::Result<T, Failure>;
