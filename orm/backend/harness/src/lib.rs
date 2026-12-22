//! The mock Tauri app TypeScript tests reach over the IPC socket. An app's own harness is a
//! binary that calls `run` with its migrations and, if it has any, its own commands.

use std::io::BufRead;

pub use tauri;
pub use tauri::test::MockRuntime;
pub use tauri_plugin_7otion_sqlite as sqlite;

use tauri::WebviewWindowBuilder;
use tauri::test::mock_builder;

/// Builds the mock app with `sqlite` and the IPC socket, lets `extend` add to it, then serves
/// until its stdin closes. `[harness] ready` on stdout tells the tests it listens.
pub fn run(
    sqlite: sqlite::Builder,
    extend: impl FnOnce(tauri::Builder<MockRuntime>) -> tauri::Builder<MockRuntime>,
) {
    let app = extend(
        mock_builder()
            .plugin(sqlite.build())
            .plugin(tauri_plugin_7otion_ipc::Builder::new().port(0).build()),
    )
    .build(tauri::generate_context!("tauri.conf.json", crate::context))
    .expect("the mock app builds");

    let _webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("the mock webview builds");

    println!("[harness] ready");
    for _ in std::io::stdin().lock().lines() {}
}

/// `tauri` as `generate_context!` reaches it, but with no default window icon: the mock app draws
/// no window, and on Windows Tauri reads the icon from resources an app's harness binary lacks.
#[doc(hidden)]
pub mod context {
    pub use tauri::*;

    pub mod image {
        pub use tauri::image::*;

        pub fn default_window_icon_from_app_icon_resource() -> Option<Image<'static>> {
            None
        }
    }
}
