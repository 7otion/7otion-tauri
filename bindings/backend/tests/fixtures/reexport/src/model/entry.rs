#[derive(serde::Serialize)]
pub struct Entry {
    pub tags: Vec<Tag>,
}

#[derive(serde::Serialize)]
pub struct Tag {
    pub name: String,
}
