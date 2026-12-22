macro_rules! define {
    ($name:ident) => {
        #[derive(serde::Serialize)]
        pub struct $name;
    };
}

define!(Thing);

#[tauri::command]
fn open(target: Missing) {}

#[tauri::command]
fn make() -> Thing {
    todo!()
}
