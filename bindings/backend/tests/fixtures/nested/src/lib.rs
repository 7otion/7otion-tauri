mod library;
mod media;

use media::probe::Probe as FileProbe;

#[tauri::command]
fn probe(path: String) -> FileProbe {
    todo!()
}
