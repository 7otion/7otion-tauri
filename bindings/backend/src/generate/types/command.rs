//! A function with `#[tauri::command]` to a command.

use heck::{ToLowerCamelCase, ToSnakeCase};
use syn::ext::IdentExt;
use syn::{FnArg, ItemFn, Pat, ReturnType, Type};

use super::{Found, Reached, Scope, Translator};
use crate::generate::error::Error;
use crate::generate::model::{Arg, Command, Location, Ts, Use};
use crate::generate::resolve::COMMAND;
use crate::generate::serde;

/// A command, when `item` is a function with `#[tauri::command]`.
pub fn command(
    translator: &mut Translator,
    scope: &Scope,
    item: &ItemFn,
) -> Result<Option<(Command, Reached)>, Error> {
    let Some(attr) = item
        .attrs
        .iter()
        .find(|attr| is_command(translator, scope, attr.path()))
    else {
        return Ok(None);
    };
    let name = item.sig.ident.unraw().to_string();
    let at = scope.at(&item.sig.ident);
    let fail = |at: Location, help| Error::Command {
        at,
        name: name.clone(),
        help,
    };
    let case = command_case(attr).map_err(|help| fail(at.clone(), help))?;
    let mut scope = scope.clone();
    scope.unbound = item
        .sig
        .generics
        .type_params()
        .map(|param| param.ident.to_string())
        .collect();

    let mut refs = Vec::new();
    let mut args = Vec::new();
    for input in &item.sig.inputs {
        let FnArg::Typed(typed) = input else {
            return Err(fail(
                scope.at(input),
                "a command is a free function, without self",
            ));
        };
        let Pat::Ident(pattern) = &*typed.pat else {
            return Err(fail(
                scope.at(&typed.pat),
                "each argument needs a plain name, which is the key the webview sends it under",
            ));
        };
        if is_injected(translator, &scope, &typed.ty) {
            continue;
        }
        let ty = translator.ty(&scope, &typed.ty)?;
        refs.extend(translator.take_refs().into_iter().map(|r| (r, Use::INPUT)));
        let arg = pattern.ident.unraw().to_string();
        args.push(Arg {
            key: case.key(&arg),
            name: arg,
            ty,
        });
    }

    let (returns, rejects) = match &item.sig.output {
        ReturnType::Default => (Ts::Void, None),
        ReturnType::Type(_, ty) => translator.returns(&scope, ty)?,
    };
    refs.extend(translator.take_refs().into_iter().map(|r| (r, Use::OUTPUT)));

    Ok(Some((
        Command {
            name,
            module: scope.module.clone(),
            location: at,
            docs: serde::docs(&item.attrs),
            args,
            returns,
            rejects,
        },
        refs,
    )))
}

/// How a command's argument names become the keys `invoke` sends, as `tauri::command` decides.
#[derive(Clone, Copy)]
enum ArgCase {
    Camel,
    Snake,
}

impl ArgCase {
    fn key(self, name: &str) -> String {
        match self {
            Self::Camel => name.to_lower_camel_case(),
            Self::Snake => name.to_snake_case(),
        }
    }
}

fn command_case(attr: &syn::Attribute) -> Result<ArgCase, &'static str> {
    let mut case = ArgCase::Camel;
    if matches!(attr.meta, syn::Meta::Path(_)) {
        return Ok(case);
    }
    let mut refused = None;
    attr.parse_nested_meta(|meta| {
        if meta.path.is_ident("rename_all") {
            let value: syn::LitStr = meta.value()?.parse()?;
            match value.value().as_str() {
                "camelCase" => case = ArgCase::Camel,
                "snake_case" => case = ArgCase::Snake,
                _ => refused = Some("rename_all takes \"camelCase\" or \"snake_case\""),
            }
        } else if meta.input.peek(syn::Token![=]) {
            meta.value()?.parse::<syn::Expr>()?;
        }
        Ok(())
    })
    .map_err(|_| "its #[tauri::command] arguments do not parse")?;
    match refused {
        Some(help) => Err(help),
        None => Ok(case),
    }
}

fn is_command(translator: &Translator, scope: &Scope, path: &syn::Path) -> bool {
    let segments: Vec<String> = path
        .segments
        .iter()
        .map(|segment| segment.ident.to_string())
        .collect();
    if segments == ["tauri", "command"] {
        return true;
    }
    if segments.last().map(String::as_str) != Some("command") {
        return false;
    }
    matches!(
        translator.lookup.find(&scope.module, path, &scope.at(path)),
        Ok(Found::Foreign(found)) if found == COMMAND
    )
}

fn is_injected(translator: &Translator, scope: &Scope, ty: &Type) -> bool {
    let mut ty = ty;
    while let Type::Reference(inner) = ty {
        ty = &inner.elem;
    }
    let Type::Path(path) = ty else {
        return false;
    };
    matches!(
        translator.lookup.find(&scope.module, &path.path, &scope.at(ty)),
        Ok(Found::Foreign(found)) if translator.config.is_injected(&found)
    )
}
