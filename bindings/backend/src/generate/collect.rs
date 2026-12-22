//! Every command and event of the crate, and every wire type they reach.

use std::collections::{BTreeMap, HashMap, VecDeque};

use syn::ext::IdentExt;
use syn::{Expr, Item, Lit, Type};

use super::Config;
use super::error::{Error, Errors};
use super::model::{Api, EventDecl, Location, Shape, Ts, TypeRef, Use, WireType};
use super::resolve::Resolver;
use super::serde;
use super::source::Tree;
use super::types::{self, Found, Lookup, Scope, Translator, TypeDef, location};

/// The type an event constant is declared with.
const EVENT: &str = "tauri_7otion_bindings::Event";

pub fn collect(config: &Config) -> Result<Api, Errors> {
    let (tree, mut errors) = Tree::read(&config.source);
    let resolver = Resolver::new(&tree, config);
    let defs = definitions(&tree, &resolver);
    let mut translator = Translator::new(config, &resolver);
    let mut api = Api {
        modules: tree
            .modules
            .iter()
            .map(|module| module.path.clone())
            .collect(),
        ..Api::default()
    };
    let mut queue: VecDeque<(TypeRef, Use)> = VecDeque::new();

    for module in &tree.modules {
        let scope = Scope::new(module.path.clone(), module.file.clone());
        for item in &module.items {
            match item {
                Item::Fn(item) => match types::command(&mut translator, &scope, item) {
                    Ok(Some((command, reached))) => {
                        api.commands.push(command);
                        queue.extend(reached);
                    }
                    Ok(None) => {}
                    Err(error) => {
                        translator.take_refs();
                        errors.push(error);
                    }
                },
                Item::Const(item) => match event(&mut translator, &resolver, &scope, item) {
                    Ok(Some(event)) => {
                        queue.extend(translator.take_refs().into_iter().map(|r| (r, Use::OUTPUT)));
                        api.events.push(event);
                    }
                    Ok(None) => {}
                    Err(error) => {
                        translator.take_refs();
                        errors.push(error);
                    }
                },
                _ => {}
            }
        }
    }

    let mut used: BTreeMap<TypeRef, Use> = BTreeMap::new();
    let mut built: BTreeMap<TypeRef, WireType> = BTreeMap::new();
    let mut failed: BTreeMap<TypeRef, Error> = BTreeMap::new();
    while let Some((found, direction)) = queue.pop_front() {
        let before = used.get(&found).copied().unwrap_or_default();
        let now = before.union(direction);
        if now == before {
            continue;
        }
        used.insert(found.clone(), now);
        let result = match defs.get(&found) {
            Some(def) => types::wire_type(&mut translator, def, now),
            None => virtual_type(config, &resolver, &found, now),
        };
        match result {
            Ok((wire, reached)) => {
                failed.remove(&found);
                built.insert(found, wire);
                queue.extend(reached);
            }
            Err(error) => {
                translator.take_refs();
                built.remove(&found);
                failed.insert(found, error);
            }
        }
    }
    errors.extend(failed.into_values());

    let order: HashMap<&[String], usize> = tree
        .modules
        .iter()
        .enumerate()
        .map(|(index, module)| (module.path.as_slice(), index))
        .collect();
    api.types = built.into_values().collect();
    api.types.sort_by_key(|wire| {
        (
            order
                .get(wire.module.as_slice())
                .copied()
                .unwrap_or(usize::MAX),
            wire.location.line,
        )
    });

    collisions(
        "type",
        api.types.iter().map(|wire| (&wire.name, &wire.location)),
        &mut errors,
    );
    collisions(
        "command",
        api.commands
            .iter()
            .map(|command| (&command.name, &command.location)),
        &mut errors,
    );
    collisions(
        "event",
        api.events
            .iter()
            .map(|event| (&event.name, &event.location)),
        &mut errors,
    );

    if errors.is_empty() {
        Ok(api)
    } else {
        errors.sort_by_key(|error| (error.location().is_none(), error.location().cloned()));
        Err(Errors(errors))
    }
}

/// Every struct and enum of the crate, with where serde is implemented for it by hand.
fn definitions(tree: &Tree, resolver: &Resolver) -> BTreeMap<TypeRef, TypeDef> {
    let mut defs = BTreeMap::new();
    for module in &tree.modules {
        for item in &module.items {
            if matches!(item, Item::Struct(_) | Item::Enum(_) | Item::Union(_)) {
                let def = TypeDef::new(item.clone(), module.path.clone(), module.file.clone());
                defs.insert(def.type_ref(), def);
            }
        }
    }
    for module in &tree.modules {
        for item in &module.items {
            let Item::Impl(item) = item else { continue };
            let Some((trait_path, _)) = &item.trait_ else {
                continue;
            };
            let Some(trait_name) = trait_path.segments.last().map(|s| s.ident.to_string()) else {
                continue;
            };
            if trait_name != "Serialize" && trait_name != "Deserialize" {
                continue;
            }
            let Type::Path(self_ty) = &*item.self_ty else {
                continue;
            };
            let at = location(&module.file, &item.self_ty);
            let Ok(Found::Item(found)) = resolver.find(&module.path, &self_ty.path, &at) else {
                continue;
            };
            if let Some(def) = defs.get_mut(&found) {
                if trait_name == "Serialize" {
                    def.serialize_impl = Some(at);
                } else {
                    def.deserialize_impl = Some(at);
                }
            }
        }
    }
    defs
}

/// A type only `Config::type_as` defines.
fn virtual_type(
    config: &Config,
    resolver: &Resolver,
    found: &TypeRef,
    used: Use,
) -> Result<(WireType, types::Reached), Error> {
    let location = resolver
        .virtual_types
        .borrow()
        .get(found)
        .cloned()
        .unwrap_or_else(|| Location {
            file: config.source.clone().into(),
            line: 0,
        });
    let ts = config
        .type_as_of(&found.module, &found.name)
        .cloned()
        .unwrap_or(Ts::Null);
    Ok((
        WireType {
            name: found.name.clone(),
            module: found.module.clone(),
            location,
            docs: None,
            used,
            shape: Shape::Alias(ts),
        },
        Vec::new(),
    ))
}

/// `const NAME: Event<Payload> = Event::new("name");`
fn event(
    translator: &mut Translator,
    resolver: &Resolver,
    scope: &Scope,
    item: &syn::ItemConst,
) -> Result<Option<EventDecl>, Error> {
    let Type::Path(ty) = &*item.ty else {
        return Ok(None);
    };
    let Some(last) = ty.path.segments.last() else {
        return Ok(None);
    };
    if last.ident != "Event" {
        return Ok(None);
    }
    let at = scope.at(&item.ident);
    match resolver.find(&scope.module, &ty.path, &at) {
        Ok(Found::Foreign(path)) if path == EVENT => {}
        _ => return Ok(None),
    }
    let constant = item.ident.unraw().to_string();
    let fail = |help| Error::Event {
        at: at.clone(),
        name: constant.clone(),
        help,
    };
    let syn::PathArguments::AngleBracketed(args) = &last.arguments else {
        return Err(fail("Event takes its payload type: Event<Payload>"));
    };
    let payload = match args.args.first() {
        Some(syn::GenericArgument::Type(payload)) if args.args.len() == 1 => payload,
        _ => return Err(fail("Event takes its payload type: Event<Payload>")),
    };
    let name = match &*item.expr {
        Expr::Call(call)
            if matches!(&*call.func, Expr::Path(func)
                if func.path.segments.last().is_some_and(|s| s.ident == "new"))
                && call.args.len() == 1 =>
        {
            match &call.args[0] {
                Expr::Lit(lit) => match &lit.lit {
                    Lit::Str(name) => Some(name.value()),
                    _ => None,
                },
                _ => None,
            }
        }
        _ => None,
    };
    let Some(name) = name else {
        return Err(fail(
            "its value must be Event::new(\"name\") with the name written out",
        ));
    };
    Ok(Some(EventDecl {
        constant,
        name,
        payload: translator.ty(scope, payload)?,
        module: scope.module.clone(),
        location: at,
        docs: serde::docs(&item.attrs),
    }))
}

fn collisions<'a>(
    what: &'static str,
    items: impl Iterator<Item = (&'a String, &'a Location)>,
    errors: &mut Vec<Error>,
) {
    let mut seen: HashMap<&String, &Location> = HashMap::new();
    for (name, at) in items {
        match seen.get(name) {
            Some(first) => errors.push(Error::Collision {
                what,
                name: name.clone(),
                first: (*first).clone(),
                second: at.clone(),
            }),
            None => {
                seen.insert(name, at);
            }
        }
    }
}
