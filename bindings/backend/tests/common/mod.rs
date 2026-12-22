#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::sync::Arc;

use syn::{Item, UseTree};
use tauri_7otion_bindings::generate::model::Api;
use tauri_7otion_bindings::generate::model::{Command, Location, Ts, TypeRef, Use, WireType};
use tauri_7otion_bindings::generate::types::{
    self, Alias, Found, Lookup, PRELUDE, Reached, Scope, Translator, TypeDef,
};
use tauri_7otion_bindings::generate::{Config, Error, Errors};

pub const FILE: &str = "src/lib.rs";

/// One file of source as the crate root, with its `use` items read as paths of other crates.
pub struct Snippet {
    items: Vec<Item>,
    uses: Vec<(String, String)>,
}

impl Snippet {
    pub fn parse(code: &str) -> Self {
        let file = syn::parse_file(code).expect("the snippet parses");
        let mut uses = Vec::new();
        for item in &file.items {
            if let Item::Use(item) = item {
                flatten(&item.tree, &mut Vec::new(), &mut uses);
            }
        }
        Self {
            items: file.items,
            uses,
        }
    }

    pub fn def(&self, name: &str) -> TypeDef {
        let item = self
            .items
            .iter()
            .find(|item| ident(item).as_deref() == Some(name))
            .unwrap_or_else(|| panic!("the snippet defines {name}"))
            .clone();
        let mut def = TypeDef::new(item, Vec::new(), file());
        for item in &self.items {
            let Item::Impl(item) = item else { continue };
            let Some((trait_path, _)) = &item.trait_ else {
                continue;
            };
            let syn::Type::Path(self_ty) = &*item.self_ty else {
                continue;
            };
            if !self_ty.path.is_ident(name) {
                continue;
            }
            let at = types::location(&file(), &item.self_ty);
            match trait_path.segments.last().map(|s| s.ident.to_string()) {
                Some(t) if t == "Serialize" => def.serialize_impl = Some(at),
                Some(t) if t == "Deserialize" => def.deserialize_impl = Some(at),
                _ => {}
            }
        }
        def
    }
}

fn ident(item: &Item) -> Option<String> {
    match item {
        Item::Struct(item) => Some(item.ident.to_string()),
        Item::Enum(item) => Some(item.ident.to_string()),
        Item::Union(item) => Some(item.ident.to_string()),
        Item::Type(item) => Some(item.ident.to_string()),
        Item::Fn(item) => Some(item.sig.ident.to_string()),
        _ => None,
    }
}

fn flatten(tree: &UseTree, prefix: &mut Vec<String>, out: &mut Vec<(String, String)>) {
    match tree {
        UseTree::Path(path) => {
            prefix.push(path.ident.to_string());
            flatten(&path.tree, prefix, out);
            prefix.pop();
        }
        UseTree::Name(name) => {
            let mut full = prefix.clone();
            full.push(name.ident.to_string());
            out.push((name.ident.to_string(), normalize(&full)));
        }
        UseTree::Rename(rename) => {
            let mut full = prefix.clone();
            full.push(rename.ident.to_string());
            out.push((rename.rename.to_string(), normalize(&full)));
        }
        UseTree::Group(group) => {
            for tree in &group.items {
                flatten(tree, prefix, out);
            }
        }
        UseTree::Glob(_) => {}
    }
}

fn normalize(segments: &[String]) -> String {
    let joined = segments.join("::");
    for root in ["core::", "alloc::"] {
        if let Some(rest) = joined.strip_prefix(root) {
            return format!("std::{rest}");
        }
    }
    joined
}

impl Lookup for Snippet {
    fn find(&self, module: &[String], path: &syn::Path, at: &Location) -> Result<Found, Error> {
        let segments: Vec<String> = path
            .segments
            .iter()
            .map(|segment| segment.ident.to_string())
            .collect();
        let local = match segments.as_slice() {
            [name] => Some(name),
            [root, name] if root == "crate" => Some(name),
            _ => None,
        };
        let Some(name) = local else {
            return Ok(Found::Foreign(normalize(&segments)));
        };
        for item in &self.items {
            match item {
                Item::Struct(item) if item.ident == name => {
                    return Ok(Found::Item(TypeRef::new(&[], name)));
                }
                Item::Enum(item) if item.ident == name => {
                    return Ok(Found::Item(TypeRef::new(&[], name)));
                }
                Item::Union(item) if item.ident == name => {
                    return Ok(Found::Item(TypeRef::new(&[], name)));
                }
                Item::Type(item) if item.ident == name => {
                    return Ok(Found::Alias(Box::new(Alias {
                        module: Vec::new(),
                        file: file(),
                        params: item
                            .generics
                            .type_params()
                            .map(|param| param.ident.to_string())
                            .collect(),
                        ty: (*item.ty).clone(),
                    })));
                }
                _ => {}
            }
        }
        if let Some((_, full)) = self.uses.iter().find(|(local, _)| local == name) {
            return Ok(Found::Foreign(full.clone()));
        }
        if let Some((_, full)) = PRELUDE.iter().find(|(local, _)| local == name) {
            return Ok(Found::Foreign(full.to_string()));
        }
        Err(Error::Unresolved {
            at: at.clone(),
            name: name.clone(),
            module: format!("crate{}", module.join("::")),
            macros: false,
        })
    }
}

pub fn file() -> Arc<Path> {
    Arc::from(Path::new(FILE))
}

pub fn config() -> Config {
    Config::new("src", "out")
}

pub fn scope() -> Scope {
    Scope::new(Vec::new(), file())
}

/// `ty` translated where `code` is the crate root.
pub fn ty_in_with(config: &Config, code: &str, ty: &str) -> Result<Ts, Error> {
    let snippet = Snippet::parse(code);
    let ty: syn::Type = syn::parse_str(ty).expect("the type parses");
    Translator::new(config, &snippet).ty(&scope(), &ty)
}

pub fn ty_in(code: &str, ty: &str) -> Result<Ts, Error> {
    ty_in_with(&config(), code, ty)
}

pub fn ty(ty: &str) -> Result<Ts, Error> {
    ty_in("", ty)
}

/// What a command returning `ty` resolves and rejects with.
pub fn returns_in(code: &str, ty: &str) -> Result<(Ts, Option<Ts>), Error> {
    let snippet = Snippet::parse(code);
    let ty: syn::Type = syn::parse_str(ty).expect("the type parses");
    let config = config();
    Translator::new(&config, &snippet).returns(&scope(), &ty)
}

pub fn wire_reached_with(
    config: &Config,
    code: &str,
    name: &str,
    used: Use,
) -> Result<(WireType, Reached), Error> {
    let snippet = Snippet::parse(code);
    let def = snippet.def(name);
    let mut translator = Translator::new(config, &snippet);
    types::wire_type(&mut translator, &def, used)
}

pub fn wire_with(config: &Config, code: &str, name: &str, used: Use) -> Result<WireType, Error> {
    wire_reached_with(config, code, name, used).map(|(wire, _)| wire)
}

pub fn wire(code: &str, name: &str, used: Use) -> Result<WireType, Error> {
    wire_with(&config(), code, name, used)
}

/// The first command of `code`, with the types it reaches.
pub fn command_with(config: &Config, code: &str) -> Result<(Command, Reached), Error> {
    let snippet = Snippet::parse(code);
    let mut translator = Translator::new(config, &snippet);
    for item in &snippet.items {
        if let Item::Fn(item) = item
            && let Some(found) = types::command(&mut translator, &scope(), item)?
        {
            return Ok(found);
        }
    }
    panic!("the snippet holds no command")
}

pub fn command(code: &str) -> Result<Command, Error> {
    command_with(&config(), code).map(|(command, _)| command)
}

pub fn is_command(code: &str) -> bool {
    let snippet = Snippet::parse(code);
    let config = config();
    let mut translator = Translator::new(&config, &snippet);
    snippet.items.iter().any(|item| {
        matches!(item, Item::Fn(item)
            if matches!(types::command(&mut translator, &scope(), item), Ok(Some(_))))
    })
}

pub fn at(line: usize) -> Location {
    Location { file: file(), line }
}

/// The `src` folder of a fixture crate in `tests/fixtures`.
pub fn fixture(case: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(case)
        .join("src")
}

pub fn read_with(case: &str, configure: impl FnOnce(Config) -> Config) -> Result<Api, Errors> {
    tauri_7otion_bindings::generate::read(&configure(Config::new(fixture(case), "out")))
}

pub fn read(case: &str) -> Result<Api, Errors> {
    read_with(case, |config| config)
}

/// The file of a location, from the fixture's `src` folder, with `/` between folders.
pub fn file_of(location: &Location) -> String {
    let path = location.file.to_string_lossy().replace('\\', "/");
    path.rsplit_once("/src/")
        .map(|(_, rest)| rest.to_owned())
        .unwrap_or(path)
}

pub fn place(location: &Location) -> String {
    format!("{}:{}", file_of(location), location.line)
}
