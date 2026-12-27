//! One generated file: its imports, then its types, commands and events in source order.

use std::collections::{BTreeMap, BTreeSet};

use heck::ToUpperCamelCase;

use crate::ARGUMENT_HEADER;
use crate::generate::model::{
    BYTES_PARAMETER, Command, EventDecl, Location, Shape, Ts, TypeRef, VariantData, WireType,
};

use super::declare::{declaration, expr};
use super::{JSON_FILE, WIDTH, doc, identifier, key, literal};

/// What a file declares.
pub enum Entry<'a> {
    Type(&'a WireType),
    Command(&'a Command),
    Event(&'a EventDecl),
}

/// The text of the file `name`, whose entries are in source order.
pub fn file(
    header: &str,
    name: &str,
    entries: &[Entry],
    file_of: &dyn Fn(&TypeRef) -> String,
) -> String {
    let mut imports: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for ts in entries.iter().flat_map(types_of) {
        match ts {
            Ts::Json if name != JSON_FILE => {
                imports
                    .entry(JSON_FILE.to_owned())
                    .or_default()
                    .insert("Json".into());
            }
            Ts::Named(found) => {
                let file = file_of(found);
                if file != name {
                    imports.entry(file).or_default().insert(found.name.clone());
                }
            }
            _ => {}
        }
    }

    let mut out = format!("{header}\n\n");
    let mut head = Vec::new();
    if entries
        .iter()
        .any(|entry| matches!(entry, Entry::Command(_)))
    {
        head.push("import { invoke } from '@tauri-apps/api/core';\n".to_owned());
    }
    if entries.iter().any(|entry| matches!(entry, Entry::Event(_))) {
        head.push("import { listen, type UnlistenFn } from '@tauri-apps/api/event';\n".to_owned());
    }
    for (file, names) in &imports {
        let names: Vec<&str> = names.iter().map(String::as_str).collect();
        let line = format!("import type {{ {} }} from './{file}';\n", names.join(", "));
        if line.len() <= WIDTH + 1 {
            head.push(line);
        } else {
            let listed: String = names.iter().map(|name| format!("\t{name},\n")).collect();
            head.push(format!("import type {{\n{listed}}} from './{file}';\n"));
        }
    }
    if !head.is_empty() {
        out.push_str(&head.concat());
        out.push('\n');
    }
    let bodies: Vec<String> = entries
        .iter()
        .map(|entry| match entry {
            Entry::Type(wire) => declaration(wire),
            Entry::Command(command) => function(command),
            Entry::Event(event) => listener(event),
        })
        .collect();
    out.push_str(&bodies.join("\n"));
    out
}

/// Every `Json` and named type the entry mentions.
pub fn types_of<'a>(entry: &Entry<'a>) -> Vec<&'a Ts> {
    let mut found = Vec::new();
    match entry {
        Entry::Type(wire) => shape_types(&wire.shape, &mut found),
        Entry::Command(command) => {
            for arg in &command.args {
                types_in(&arg.ty, &mut found);
            }
            types_in(&command.returns, &mut found);
        }
        Entry::Event(event) => types_in(&event.payload, &mut found),
    }
    found
}

pub fn module_of<'a>(entry: &Entry<'a>) -> &'a [String] {
    match entry {
        Entry::Type(wire) => &wire.module,
        Entry::Command(command) => &command.module,
        Entry::Event(event) => &event.module,
    }
}

pub fn location_of<'a>(entry: &Entry<'a>) -> &'a Location {
    match entry {
        Entry::Type(wire) => &wire.location,
        Entry::Command(command) => &command.location,
        Entry::Event(event) => &event.location,
    }
}

/// The name the entry exports.
pub fn export_of(entry: &Entry) -> String {
    match entry {
        Entry::Type(wire) => wire.name.clone(),
        Entry::Command(command) => identifier(&command.function()),
        Entry::Event(event) => identifier(&listener_name(event)),
    }
}

fn listener_name(event: &EventDecl) -> String {
    format!("on{}", event.name.to_upper_camel_case())
}

fn shape_types<'a>(shape: &'a Shape, found: &mut Vec<&'a Ts>) {
    match shape {
        Shape::Alias(ts) => types_in(ts, found),
        Shape::Struct(fields) => fields.iter().for_each(|field| types_in(&field.ty, found)),
        Shape::Enum(shape) => {
            for variant in &shape.variants {
                match &variant.data {
                    VariantData::Unit => {}
                    VariantData::Newtype(ts) | VariantData::Untagged(ts) => types_in(ts, found),
                    VariantData::Tuple(items) => items.iter().for_each(|ts| types_in(ts, found)),
                    VariantData::Struct(fields) => {
                        fields.iter().for_each(|field| types_in(&field.ty, found))
                    }
                }
            }
        }
    }
}

/// Every `Json` and named type inside `ts`.
fn types_in<'a>(ts: &'a Ts, found: &mut Vec<&'a Ts>) {
    match ts {
        Ts::Json | Ts::Named(_) => found.push(ts),
        Ts::Nullable(inner) | Ts::Array(inner) => types_in(inner, found),
        Ts::Tuple(items) => items.iter().for_each(|item| types_in(item, found)),
        Ts::Record(key, value) => {
            types_in(key, found);
            types_in(value, found);
        }
        _ => {}
    }
}

fn function(command: &Command) -> String {
    let returns = expr(&command.returns, false);
    let mut params: Vec<(String, String)> = command
        .args
        .iter()
        .map(|arg| (identifier(&arg.parameter()), expr(&arg.ty, true)))
        .collect();
    if command.with_bytes {
        params.push((BYTES_PARAMETER.to_owned(), "Uint8Array".to_owned()));
    }
    let mut out = doc(command.docs.as_deref(), "");
    out.push_str(&signature(
        &identifier(&command.function()),
        &params
            .iter()
            .map(|(name, ty)| format!("{name}: {ty}"))
            .collect::<Vec<_>>(),
        &format!("Promise<{returns}>"),
    ));
    let call = format!("invoke<{returns}>({}", literal(&command.name));
    if params.is_empty() {
        out.push_str(&format!("\treturn {call});\n}}\n"));
        return out;
    }
    if command.with_bytes {
        let value = &params[0].0;
        out.push_str(&format!(
            "\treturn {call}, {BYTES_PARAMETER}, {{\n\t\theaders: {{ {ARGUMENT_HEADER}: \
             encodeURIComponent(JSON.stringify({value})) }},\n\t}});\n}}\n"
        ));
        return out;
    }
    let entries: Vec<String> = command
        .args
        .iter()
        .zip(&params)
        .map(|(arg, (param, _))| match arg.key == *param {
            true => param.clone(),
            false => format!("{}: {param}", key(&arg.key)),
        })
        .collect();
    let line = format!("\treturn {call}, {{ {} }});", entries.join(", "));
    if line.len() <= WIDTH {
        out.push_str(&line);
        out.push('\n');
    } else {
        out.push_str(&format!("\treturn {call}, {{\n"));
        for entry in &entries {
            out.push_str(&format!("\t\t{entry},\n"));
        }
        out.push_str("\t});\n");
    }
    out.push_str("}\n");
    out
}

fn listener(event: &EventDecl) -> String {
    let name = listener_name(event);
    let mut out = doc(event.docs.as_deref(), "");
    let unit = matches!(event.payload, Ts::Null | Ts::Void);
    let payload = expr(&event.payload, false);
    let handler = match unit {
        true => "handler: () => void".to_owned(),
        false => format!("handler: (payload: {payload}) => void"),
    };
    out.push_str(&signature(
        &identifier(&name),
        &[handler],
        "Promise<UnlistenFn>",
    ));
    let line = match unit {
        true => format!(
            "\treturn listen({}, () => handler());",
            literal(&event.name)
        ),
        false => format!(
            "\treturn listen<{payload}>({}, (event) => handler(event.payload));",
            literal(&event.name)
        ),
    };
    if line.len() <= WIDTH {
        out.push_str(&line);
        out.push('\n');
    } else {
        let callback = match unit {
            true => "() => handler()",
            false => "(event) => handler(event.payload)",
        };
        let generic = match unit {
            true => String::new(),
            false => format!("<{payload}>"),
        };
        out.push_str(&format!(
            "\treturn listen{generic}(\n\t\t{},\n\t\t{callback},\n\t);\n",
            literal(&event.name)
        ));
    }
    out.push_str("}\n");
    out
}

/// `export function name(params): returns {`, with the parameters one per line when long.
fn signature(name: &str, params: &[String], returns: &str) -> String {
    let line = format!(
        "export function {name}({}): {returns} {{\n",
        params.join(", ")
    );
    if line.len() <= WIDTH + 1 {
        return line;
    }
    let listed: String = params.iter().map(|param| format!("\t{param},\n")).collect();
    format!("export function {name}(\n{listed}): {returns} {{\n")
}
