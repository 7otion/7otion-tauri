mod invoke;
mod server;

pub const CLIENT_HEADER: &str = "x-7otion-client";
pub const CLIENT_CLOSED: &str = "7otion-ipc://client-closed";

use tauri::Runtime;
use tauri::plugin::TauriPlugin;

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new().build()
}

pub struct Builder {
    port: Option<u16>,
    window: String,
}

impl Default for Builder {
    fn default() -> Self {
        Self {
            port: None,
            window: "main".to_owned(),
        }
    }
}

impl Builder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn port(mut self, port: u16) -> Self {
        self.port = Some(port);
        self
    }

    pub fn window(mut self, label: &str) -> Self {
        self.window = label.to_owned();
        self
    }

    pub fn build<R: Runtime>(self) -> TauriPlugin<R> {
        tauri::plugin::Builder::new("7otion-ipc")
            .setup(move |app, _api| {
                let Some(dev_url) = app.config().build.dev_url.clone() else {
                    eprintln!("[7otion-ipc] the Tauri config has no devUrl, so nothing listens");
                    return Ok(());
                };
                let port = self
                    .port
                    .unwrap_or(dev_url.port_or_known_default().unwrap_or(1420) + 2);
                server::serve(
                    app.clone(),
                    server::Config {
                        port,
                        origin: dev_url.origin().ascii_serialization(),
                        window: self.window,
                    },
                );
                Ok(())
            })
            .build()
    }
}
