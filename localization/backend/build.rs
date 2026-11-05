const COMMANDS: &[&str] = &["list_packs", "read_pack", "install_pack", "export_template"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
