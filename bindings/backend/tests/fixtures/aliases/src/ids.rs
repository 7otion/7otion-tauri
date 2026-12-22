pub type Ids = Vec<Option<Id>>;

#[derive(serde::Serialize, serde::Deserialize)]
pub struct Id(pub u64);
