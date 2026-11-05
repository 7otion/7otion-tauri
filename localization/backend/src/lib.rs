mod blocking;
mod commands;
mod error;
mod pack;
mod paths;

#[cfg(test)]
mod tests;

pub use error::{Error, Result};

use tauri::plugin::TauriPlugin;
use tauri::{Manager, Runtime};

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new().build()
}

pub(crate) struct Template(Option<&'static str>);

#[derive(Default)]
pub struct Builder {
    template: Option<&'static str>,
}

impl Builder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn template(mut self, english: &'static str) -> Self {
        self.template = Some(english);
        self
    }

    pub fn build<R: Runtime>(self) -> TauriPlugin<R> {
        let template = self.template;
        tauri::plugin::Builder::new("7otion-localization")
            .invoke_handler(tauri::generate_handler![
                commands::list_packs::list_packs,
                commands::read_pack::read_pack,
                commands::install_pack::install_pack,
                commands::export_template::export_template,
            ])
            .setup(move |app, _api| {
                app.manage(Template(template));
                Ok(())
            })
            .build()
    }
}
