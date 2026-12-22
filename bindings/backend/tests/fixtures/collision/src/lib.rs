mod a;
mod b;
mod c;

#[tauri::command]
fn first() -> a::Found {
    todo!()
}

#[tauri::command]
fn second() -> b::Found {
    todo!()
}
