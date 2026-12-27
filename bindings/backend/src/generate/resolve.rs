//! What a path names, through a module's items, its `use` items, its globs and the prelude.

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};

use syn::ext::IdentExt;
use syn::{Item, UseTree};

use super::Config;
use super::error::Error;
use super::model::{Location, TypeRef};
use super::source::Tree;
use super::types::{Alias, Found, Lookup, PRELUDE};

/// The attribute of a command.
pub const COMMAND: &str = "tauri::command";

/// The type an event constant is declared with.
pub const EVENT: &str = "tauri_7otion_bindings::Event";

/// The type of a command's argument that comes with raw bytes.
pub const WITH_BYTES: &str = "tauri_7otion_bindings::WithBytes";

/// A `use` path, as written.
#[derive(Clone)]
struct UsePath {
    segments: Vec<String>,
    /// Starts with `::`, so names another crate.
    absolute: bool,
}

#[derive(Default)]
struct Names {
    types: HashMap<String, Found>,
    uses: HashMap<String, UsePath>,
    globs: Vec<UsePath>,
    macros: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Ns {
    Type,
    Module,
}

enum Target {
    Module(usize),
    Found(Found),
    Foreign(Vec<String>),
}

pub struct Resolver<'a> {
    tree: &'a Tree,
    config: &'a Config,
    names: Vec<Names>,
    by_path: BTreeMap<Vec<String>, usize>,
    /// Types `Config::type_as` names that no item of the app defines, and where each was met.
    pub(crate) virtual_types: RefCell<BTreeMap<TypeRef, Location>>,
}

impl<'a> Resolver<'a> {
    pub fn new(tree: &'a Tree, config: &'a Config) -> Self {
        let mut names = Vec::new();
        let mut by_path = BTreeMap::new();
        for (index, module) in tree.modules.iter().enumerate() {
            by_path.insert(module.path.clone(), index);
            let mut found = Names::default();
            for item in &module.items {
                match item {
                    Item::Struct(item) => {
                        found.types.insert(
                            item.ident.unraw().to_string(),
                            Found::Item(type_ref(&module.path, &item.ident)),
                        );
                    }
                    Item::Enum(item) => {
                        found.types.insert(
                            item.ident.unraw().to_string(),
                            Found::Item(type_ref(&module.path, &item.ident)),
                        );
                    }
                    Item::Union(item) => {
                        found.types.insert(
                            item.ident.unraw().to_string(),
                            Found::Item(type_ref(&module.path, &item.ident)),
                        );
                    }
                    Item::Type(item) => {
                        found.types.insert(
                            item.ident.unraw().to_string(),
                            Found::Alias(Box::new(Alias {
                                module: module.path.clone(),
                                file: module.file.clone(),
                                params: item
                                    .generics
                                    .type_params()
                                    .map(|param| param.ident.to_string())
                                    .collect(),
                                ty: (*item.ty).clone(),
                            })),
                        );
                    }
                    Item::Use(item) => flatten(
                        &item.tree,
                        &mut UsePath {
                            segments: Vec::new(),
                            absolute: item.leading_colon.is_some(),
                        },
                        &mut found,
                    ),
                    Item::Macro(item) if !item.mac.path.is_ident("macro_rules") => {
                        found.macros = true;
                    }
                    _ => {}
                }
            }
            names.push(found);
        }
        Self {
            tree,
            config,
            names,
            by_path,
            virtual_types: RefCell::new(BTreeMap::new()),
        }
    }

    /// The index of the module at `path`.
    pub fn module(&self, path: &[String]) -> Option<usize> {
        self.by_path.get(path).copied()
    }

    fn path_in(
        &self,
        module: usize,
        path: &UsePath,
        ns: Ns,
        visiting: &mut HashSet<(usize, String)>,
    ) -> Option<Target> {
        let segments = &path.segments;
        if path.absolute {
            return Some(Target::Foreign(segments.clone()));
        }
        let Some(first) = segments.first() else {
            return Some(Target::Module(module));
        };
        let mut current = module;
        let mut rest = &segments[..];
        match first.as_str() {
            "crate" => {
                current = 0;
                rest = &rest[1..];
            }
            "self" => rest = &rest[1..],
            "super" => {
                while rest.first().map(String::as_str) == Some("super") {
                    current = self.tree.modules[current].parent?;
                    rest = &rest[1..];
                }
            }
            "Self" => return None,
            _ if segments.len() == 1 => {
                return self
                    .name_in(module, first, ns, visiting)
                    .or_else(|| self.prelude(first, ns))
                    // A module no item names is a crate, as in `use tauri::*`.
                    .or_else(|| (ns == Ns::Module).then(|| Target::Foreign(segments.clone())));
            }
            _ => match self.name_in(module, first, Ns::Module, visiting) {
                Some(Target::Module(found)) => {
                    current = found;
                    rest = &rest[1..];
                }
                Some(Target::Foreign(foreign)) => {
                    return Some(Target::Foreign(
                        foreign.into_iter().chain(rest[1..].to_vec()).collect(),
                    ));
                }
                Some(Target::Found(_)) => return None,
                None => return Some(Target::Foreign(segments.clone())),
            },
        }
        let Some((last, middle)) = rest.split_last() else {
            return Some(Target::Module(current));
        };
        for (index, segment) in middle.iter().enumerate() {
            match self.name_in(current, segment, Ns::Module, visiting)? {
                Target::Module(found) => current = found,
                Target::Foreign(foreign) => {
                    return Some(Target::Foreign(
                        foreign
                            .into_iter()
                            .chain(rest[index + 1..].to_vec())
                            .collect(),
                    ));
                }
                Target::Found(_) => return None,
            }
        }
        self.name_in(current, last, ns, visiting)
    }

    /// `name` as the module declares or imports it. `visiting` holds the imports being followed,
    /// so a chain of them that loops ends.
    fn name_in(
        &self,
        module: usize,
        name: &str,
        ns: Ns,
        visiting: &mut HashSet<(usize, String)>,
    ) -> Option<Target> {
        let names = &self.names[module];
        let child = self.tree.child(module, name).map(Target::Module);
        let ty = names.types.get(name).cloned().map(Target::Found);
        let declared = match ns {
            Ns::Type => ty.or(child),
            Ns::Module => child.or(ty),
        };
        if declared.is_some() {
            return declared;
        }
        let key = (module, name.to_owned());
        if let Some(path) = names.uses.get(name)
            && visiting.insert(key.clone())
        {
            let found = self.path_in(module, path, ns, visiting);
            visiting.remove(&key);
            return found;
        }
        let glob_key = (module, format!("*{name}"));
        if !visiting.insert(glob_key.clone()) {
            return None;
        }
        let mut found = None;
        for glob in &names.globs {
            match self.path_in(module, glob, Ns::Module, visiting) {
                Some(Target::Module(target)) => {
                    if let Some(target) = self.name_in(target, name, ns, visiting) {
                        found = Some(target);
                        break;
                    }
                }
                Some(Target::Foreign(prefix)) => {
                    let full: Vec<String> = prefix.into_iter().chain([name.to_owned()]).collect();
                    let path = super::normalize(&full.join("::"));
                    if self.knows(&path) {
                        found = Some(Target::Foreign(full));
                        break;
                    }
                }
                Some(Target::Found(_)) | None => {}
            }
        }
        visiting.remove(&glob_key);
        found
    }

    /// Whether the generator reads the item of another crate at `path`, so a glob may bring it.
    fn knows(&self, path: &str) -> bool {
        path == COMMAND
            || path == EVENT
            || path == WITH_BYTES
            || self.config.extern_of(path).is_some()
            || self.config.is_injected(path)
    }

    /// Where `path`, which no item defines, says its type is, and under what name: the module a
    /// macro there would have to define it in.
    fn home(
        &self,
        module: usize,
        path: &UsePath,
        visiting: &mut HashSet<(usize, String)>,
    ) -> Option<(usize, String)> {
        let (last, prefix) = path.segments.split_last()?;
        let module = if prefix.is_empty() {
            module
        } else {
            let prefix = UsePath {
                segments: prefix.to_vec(),
                absolute: path.absolute,
            };
            match self.path_in(module, &prefix, Ns::Module, &mut HashSet::new())? {
                Target::Module(found) => found,
                Target::Found(_) | Target::Foreign(_) => return None,
            }
        };
        if !visiting.insert((module, last.clone())) {
            return None;
        }

        let names = &self.names[module];
        if let Some(import) = names.uses.get(last) {
            return self.home(module, import, visiting);
        }
        let here = Some((module, last.clone()));
        if names.macros {
            return here;
        }
        names
            .globs
            .iter()
            .find_map(|glob| {
                let mut import = glob.clone();
                import.segments.push(last.clone());
                self.home(module, &import, visiting)
                    .filter(|(home, _)| self.names[*home].macros)
            })
            .or(here)
    }

    fn prelude(&self, name: &str, ns: Ns) -> Option<Target> {
        let (_, full) = PRELUDE.iter().find(|(short, _)| *short == name)?;
        (ns == Ns::Type).then(|| Target::Foreign(full.split("::").map(str::to_owned).collect()))
    }
}

impl Lookup for Resolver<'_> {
    fn find(&self, module: &[String], path: &syn::Path, at: &Location) -> Result<Found, Error> {
        let index = self.module(module).unwrap_or(0);
        let written = UsePath {
            segments: path
                .segments
                .iter()
                .map(|segment| segment.ident.unraw().to_string())
                .collect(),
            absolute: path.leading_colon.is_some(),
        };
        let name = written.segments.join("::");
        let module_name = match module.is_empty() {
            true => "the crate root".to_owned(),
            false => format!("module {}", module.join("::")),
        };
        match self.path_in(index, &written, Ns::Type, &mut HashSet::new()) {
            Some(Target::Found(found)) => return Ok(found),
            Some(Target::Foreign(foreign)) => {
                return Ok(Found::Foreign(super::normalize(&foreign.join("::"))));
            }
            Some(Target::Module(_)) | None => {}
        }
        if let Some((home, name)) = self.home(index, &written, &mut HashSet::new())
            && let module = &self.tree.modules[home].path
            && self.config.type_as_of(module, &name).is_some()
        {
            let found = TypeRef {
                module: module.clone(),
                name,
            };
            self.virtual_types
                .borrow_mut()
                .entry(found.clone())
                .or_insert_with(|| at.clone());
            return Ok(Found::Item(found));
        }
        Err(Error::Unresolved {
            at: at.clone(),
            name,
            module: module_name,
            macros: self.names[index].macros,
        })
    }
}

fn type_ref(module: &[String], ident: &syn::Ident) -> TypeRef {
    TypeRef {
        module: module.to_vec(),
        name: ident.unraw().to_string(),
    }
}

fn flatten(tree: &UseTree, prefix: &mut UsePath, names: &mut Names) {
    let with = |prefix: &UsePath, last: String| UsePath {
        segments: prefix.segments.iter().cloned().chain([last]).collect(),
        absolute: prefix.absolute,
    };
    match tree {
        UseTree::Path(path) => {
            prefix.segments.push(path.ident.unraw().to_string());
            flatten(&path.tree, prefix, names);
            prefix.segments.pop();
        }
        UseTree::Name(name) if name.ident == "self" => {
            if let Some(last) = prefix.segments.last() {
                names.uses.insert(last.clone(), prefix.clone());
            }
        }
        UseTree::Name(name) => {
            let ident = name.ident.unraw().to_string();
            names.uses.insert(ident.clone(), with(prefix, ident));
        }
        UseTree::Rename(rename) => {
            if rename.rename == "_" {
                return;
            }
            let target = if rename.ident == "self" {
                prefix.clone()
            } else {
                with(prefix, rename.ident.unraw().to_string())
            };
            names.uses.insert(rename.rename.unraw().to_string(), target);
        }
        UseTree::Glob(_) => names.globs.push(prefix.clone()),
        UseTree::Group(group) => {
            for tree in &group.items {
                flatten(tree, prefix, names);
            }
        }
    }
}
