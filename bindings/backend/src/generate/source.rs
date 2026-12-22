//! The crate's modules, read from its files by following `mod` items from the crate root.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use syn::ext::IdentExt;
use syn::{Attribute, Expr, Item, ItemMod, Lit, Meta};

use super::error::Error;
use super::model::Location;
use super::types::location;

/// Every module of the crate, the root first, each before the modules it declares.
pub struct Tree {
    pub modules: Vec<Module>,
}

pub struct Module {
    /// From the crate root; empty for the root itself.
    pub path: Vec<String>,
    pub file: Arc<Path>,
    /// Its items; an inline `mod` among them is also a module of its own.
    pub items: Vec<Item>,
    pub parent: Option<usize>,
    pub children: Vec<(String, usize)>,
}

impl Tree {
    /// Reads the crate whose `src` folder is `src`: `lib.rs` is the root, or else `main.rs`.
    pub fn read(src: &Path) -> (Tree, Vec<Error>) {
        let mut reader = Reader {
            modules: Vec::new(),
            errors: Vec::new(),
        };
        let root = ["lib.rs", "main.rs"]
            .iter()
            .map(|name| src.join(name))
            .find(|path| path.is_file());
        match root {
            Some(root) => reader.file(&root, Vec::new(), None, src.to_path_buf()),
            None => reader.errors.push(Error::NoRoot {
                dir: src.to_path_buf(),
            }),
        }
        (
            Tree {
                modules: reader.modules,
            },
            reader.errors,
        )
    }

    pub fn child(&self, module: usize, name: &str) -> Option<usize> {
        self.modules[module]
            .children
            .iter()
            .find(|(child, _)| child == name)
            .map(|(_, index)| *index)
    }
}

struct Reader {
    modules: Vec<Module>,
    errors: Vec<Error>,
}

impl Reader {
    /// `dir` is where the modules this file declares are looked for.
    fn file(&mut self, path: &Path, module: Vec<String>, parent: Option<usize>, dir: PathBuf) {
        let file: Arc<Path> = Arc::from(path);
        let text = match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(source) => {
                self.errors.push(Error::Io {
                    path: path.to_path_buf(),
                    source,
                });
                return;
            }
        };
        let parsed = match syn::parse_file(&text) {
            Ok(parsed) => parsed,
            Err(error) => {
                self.errors.push(Error::Parse {
                    at: Location {
                        file,
                        line: error.span().start().line,
                    },
                    message: error.to_string(),
                });
                return;
            }
        };
        self.module(parsed.items, module, parent, file, dir, false);
    }

    fn module(
        &mut self,
        items: Vec<Item>,
        path: Vec<String>,
        parent: Option<usize>,
        file: Arc<Path>,
        dir: PathBuf,
        inline: bool,
    ) {
        let index = self.modules.len();
        if let Some(parent) = parent {
            let name = path.last().cloned().unwrap_or_default();
            self.modules[parent].children.push((name, index));
        }
        let declared: Vec<ItemMod> = items
            .iter()
            .filter_map(|item| match item {
                Item::Mod(item) if !is_test(&item.attrs) => Some(item.clone()),
                _ => None,
            })
            .collect();
        self.modules.push(Module {
            path: path.clone(),
            file: file.clone(),
            items,
            parent,
            children: Vec::new(),
        });
        for item in declared {
            let name = item.ident.unraw().to_string();
            let mut child = path.clone();
            child.push(name.clone());
            let child_dir = dir.join(&name);
            if let Some((_, content)) = item.content {
                self.module(content, child, Some(index), file.clone(), child_dir, true);
                continue;
            }
            let at = location(&file, &item.ident);
            if let Some(relative) = path_attr(&item.attrs) {
                if inline {
                    self.errors.push(Error::PathInInlineModule { at });
                    continue;
                }
                let base = file.parent().unwrap_or(Path::new(""));
                let target = base.join(relative);
                let target_dir = target.parent().unwrap_or(Path::new("")).to_path_buf();
                if target.is_file() {
                    self.file(&target, child, Some(index), target_dir);
                } else if !has_cfg(&item.attrs) {
                    self.errors.push(Error::ModuleMissing {
                        at,
                        name,
                        tried: vec![target],
                    });
                }
                continue;
            }
            let flat = dir.join(format!("{name}.rs"));
            let nested = dir.join(&name).join("mod.rs");
            match (flat.is_file(), nested.is_file()) {
                (true, true) => self.errors.push(Error::ModuleTwice {
                    at,
                    name,
                    first: Arc::from(flat),
                    second: Arc::from(nested),
                }),
                (true, false) => self.file(&flat, child, Some(index), child_dir),
                (false, true) => self.file(&nested, child, Some(index), child_dir),
                (false, false) if has_cfg(&item.attrs) => {}
                (false, false) => self.errors.push(Error::ModuleMissing {
                    at,
                    name,
                    tried: vec![flat, nested],
                }),
            }
        }
    }
}

/// `#[cfg(test)]`: a module the app never builds.
fn is_test(attrs: &[Attribute]) -> bool {
    attrs.iter().any(|attr| {
        attr.path().is_ident("cfg")
            && attr
                .parse_args::<syn::Ident>()
                .is_ok_and(|ident| ident == "test")
    })
}

fn has_cfg(attrs: &[Attribute]) -> bool {
    attrs.iter().any(|attr| attr.path().is_ident("cfg"))
}

fn path_attr(attrs: &[Attribute]) -> Option<String> {
    attrs.iter().find_map(|attr| match &attr.meta {
        Meta::NameValue(pair) if pair.path.is_ident("path") => match &pair.value {
            Expr::Lit(expr) => match &expr.lit {
                Lit::Str(text) => Some(text.value()),
                _ => None,
            },
            _ => None,
        },
        _ => None,
    })
}
