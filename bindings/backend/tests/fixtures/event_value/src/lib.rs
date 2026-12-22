use tauri_7otion_bindings::Event;

const NAME: &str = "computed";

pub const COMPUTED: Event<u8> = Event::new(NAME);
