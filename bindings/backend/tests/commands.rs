#![cfg(feature = "generate")]

mod common;

use common::{at, command, command_with, config, is_command};
use tauri_7otion_bindings::generate::Error;
use tauri_7otion_bindings::generate::model::{Arg, Ts, TypeRef, Use};

fn arg(name: &str, key: &str, ty: Ts) -> Arg {
    Arg {
        name: name.into(),
        key: key.into(),
        ty,
    }
}

#[test]
fn a_command_with_its_arguments_and_return() {
    let code = r#"
        /// Reads a file.
        #[tauri::command]
        async fn probe_file(file_path: String, deep: bool) -> Result<Vec<u8>, String> { todo!() }
    "#;
    let command = command(code).unwrap();
    assert_eq!(command.name, "probe_file");
    assert_eq!(command.function(), "probeFile");
    assert_eq!(command.path(), "crate::probe_file");
    assert_eq!(command.location, at(4));
    assert_eq!(command.docs.as_deref(), Some("Reads a file."));
    assert_eq!(
        command.args,
        vec![
            arg("file_path", "filePath", Ts::String),
            arg("deep", "deep", Ts::Boolean)
        ]
    );
    assert_eq!(command.args[0].parameter(), "filePath");
    assert_eq!(command.returns, Ts::array(Ts::Number));
    assert_eq!(command.rejects, Some(Ts::String));
}

#[test]
fn rename_all_snake_case_keeps_the_keys() {
    let code = r#"
        #[tauri::command(rename_all = "snake_case")]
        fn list_files(folder_path: String) {}
    "#;
    let command = command(code).unwrap();
    assert_eq!(
        command.args,
        vec![arg("folder_path", "folder_path", Ts::String)]
    );
    assert_eq!(command.args[0].parameter(), "folderPath");
    assert_eq!(command.returns, Ts::Void);
    assert_eq!(command.rejects, None);
}

#[test]
fn an_unknown_rename_all_is_refused() {
    let code = r#"
        #[tauri::command(rename_all = "kebab-case")]
        fn list_files(folder_path: String) {}
    "#;
    assert!(matches!(command(code), Err(Error::Command { .. })));
}

#[test]
fn injected_arguments_are_left_out() {
    let code = r#"
        use tauri::{AppHandle, State, Window};
        #[tauri::command]
        async fn act<R: tauri::Runtime>(
            app: AppHandle<R>,
            state: State<'_, Player>,
            window: Window,
            webview_window: tauri::WebviewWindow,
            webview: &tauri::Webview<R>,
            held: tauri::State<'_, Held>,
            on: bool,
        ) {}
    "#;
    assert_eq!(
        command(code).unwrap().args,
        vec![arg("on", "on", Ts::Boolean)]
    );
}

#[test]
fn more_injected_arguments_come_from_config() {
    let code = r#"
        #[tauri::command]
        fn talk(channel: tauri::ipc::Channel<u8>, on: bool) {}
    "#;
    assert!(matches!(command(code), Err(Error::Foreign { .. })));
    let config = config().injected("tauri::ipc::Channel");
    let (command, _) = command_with(&config, code).unwrap();
    assert_eq!(command.args, vec![arg("on", "on", Ts::Boolean)]);
}

#[test]
fn an_imported_command_attribute_counts() {
    assert!(is_command("use tauri::command; #[command] fn a() {}"));
    assert!(!is_command("#[test] fn a() {}"));
    assert!(!is_command("fn a() {}"));
}

#[test]
fn the_types_a_command_reaches_cross_its_way() {
    let code = r#"
        #[derive(Deserialize)] struct Place { x: u32 }
        #[derive(Serialize)] struct Picture { w: u32 }
        #[derive(Serialize)] struct Failure;
        #[tauri::command]
        fn place(place: Vec<Option<Place>>) -> Result<Picture, Failure> { todo!() }
    "#;
    let (command, reached) = command_with(&config(), code).unwrap();
    assert_eq!(
        command.args[0].ty,
        Ts::array(Ts::nullable(Ts::named(&[], "Place")))
    );
    assert_eq!(
        reached,
        vec![
            (TypeRef::new(&[], "Place"), Use::INPUT),
            (TypeRef::new(&[], "Picture"), Use::OUTPUT),
            (TypeRef::new(&[], "Failure"), Use::OUTPUT),
        ]
    );
}

#[test]
fn self_is_refused() {
    let code = r#"
        #[tauri::command]
        fn a(self) {}
    "#;
    assert!(matches!(command(code), Err(Error::Command { .. })));
}

#[test]
fn a_destructured_argument_is_refused() {
    let code = r#"
        #[tauri::command]
        fn a((x, y): (u8, u8)) {}
    "#;
    assert!(matches!(command(code), Err(Error::Command { .. })));
}

#[test]
fn a_type_parameter_as_an_argument_is_refused() {
    let code = r#"
        #[tauri::command]
        fn a<T: Serialize>(value: T) {}
    "#;
    assert!(matches!(command(code), Err(Error::Type { .. })));
}
