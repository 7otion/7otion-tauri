//! The Rust expression that registers every command.

use crate::generate::model::Command;

use super::HEADER;

/// `tauri::generate_handler![…]` with every command, sorted by path.
pub fn handler(commands: &[Command]) -> String {
    let mut paths: Vec<String> = commands.iter().map(Command::path).collect();
    paths.sort();
    let mut out = format!("{HEADER} from the commands of the crate. Do not edit.\n");
    if paths.is_empty() {
        out.push_str("tauri::generate_handler![]\n");
        return out;
    }
    out.push_str("tauri::generate_handler![\n");
    for path in paths {
        out.push_str(&format!("    {path},\n"));
    }
    out.push_str("]\n");
    out
}
