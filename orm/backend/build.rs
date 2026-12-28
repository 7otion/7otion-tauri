const COMMANDS: &[&str] = &[
    "load",
    "run",
    "begin",
    "commit",
    "rollback",
    "close",
    "travel",
    "repeat",
    "compare",
    "changes",
    "steps",
    "clear",
    "change_main_language",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
    if is_set("CARGO_FEATURE_ENCRYPTION") && is_set("CARGO_CFG_WINDOWS") {
        // What a static libcrypto calls, which libsqlite3-sys links without them.
        for library in ["user32", "advapi32"] {
            println!("cargo::rustc-link-lib={library}");
        }
    }
}

fn is_set(name: &str) -> bool {
    std::env::var_os(name).is_some()
}
