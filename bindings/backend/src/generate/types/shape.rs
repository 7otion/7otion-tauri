//! A struct or enum to the shape serde gives it in JSON.

use syn::ext::IdentExt;
use syn::{Fields, Item};

use super::{Reached, Scope, Translator, TypeDef};
use crate::generate::error::Error;
use crate::generate::model::{
    Direction, Enum, Field, Shape, Tagging, Ts, Use, Variant, VariantData, WireType,
};
use crate::generate::serde::{self, Attrs, Case, Derives};

/// The wire type `def` is, crossing in the directions of `used`, with the types of the app it
/// holds and the directions they cross in.
pub fn wire_type(
    translator: &mut Translator,
    def: &TypeDef,
    used: Use,
) -> Result<(WireType, Reached), Error> {
    let name = def.name();
    let location = def.location();
    let (attrs, generics) = match &def.item {
        Item::Struct(item) => (&item.attrs, &item.generics),
        Item::Enum(item) => (&item.attrs, &item.generics),
        _ => {
            return Err(Error::Shape {
                at: location,
                name,
                help: "a union has no JSON form: use an enum",
            });
        }
    };
    let make = |shape| WireType {
        name: name.clone(),
        module: def.module.clone(),
        location: location.clone(),
        docs: serde::docs(attrs),
        used,
        shape,
    };
    if let Some(ts) = translator.config.type_as_of(&def.module, &name) {
        return Ok((make(Shape::Alias(ts.clone())), Vec::new()));
    }
    if generics.type_params().next().is_some() || generics.const_params().next().is_some() {
        return Err(Error::Generic { at: location, name });
    }
    let container = serde::read(attrs, &name, &location)?;
    let derives = serde::derives(attrs);
    let scope = Scope::new(def.module.clone(), def.file.clone());

    let mut shape: Option<Shape> = None;
    let mut refs = Vec::new();
    for direction in used.directions() {
        let view = view(
            translator, def, &scope, &container, derives, direction, used,
        )?;
        refs.extend(
            translator
                .take_refs()
                .into_iter()
                .map(|r| (r, Use::from(direction))),
        );
        match &shape {
            Some(other) if *other != view => {
                return Err(Error::Directions { at: location, name });
            }
            Some(_) => {}
            None => shape = Some(view),
        }
    }
    let shape = shape.unwrap_or(Shape::Alias(Ts::Null));
    Ok((make(shape), refs))
}

/// The JSON of `def` in one direction: through a conversion, or as serde derives it.
fn view(
    translator: &mut Translator,
    def: &TypeDef,
    scope: &Scope,
    container: &Attrs,
    derives: Derives,
    direction: Direction,
    used: Use,
) -> Result<Shape, Error> {
    let (conversion, derived, hand, trait_name, way) = match direction {
        Direction::Input => (
            &container.from,
            derives.deserialize,
            &def.deserialize_impl,
            "Deserialize",
            "into Rust",
        ),
        Direction::Output => (
            &container.into,
            derives.serialize,
            &def.serialize_impl,
            "Serialize",
            "out of Rust",
        ),
    };
    if let Some(ty) = conversion {
        return Ok(Shape::Alias(translator.ty(scope, ty)?));
    }
    if !derived {
        return Err(match hand {
            Some(impl_at) => Error::HandWritten {
                at: def.location(),
                name: def.name(),
                trait_name,
                impl_at: impl_at.clone(),
            },
            None => Error::NoSerde {
                at: def.location(),
                name: def.name(),
                direction: way,
                trait_name,
            },
        });
    }
    match &def.item {
        Item::Struct(item) => {
            if container.tag.is_some() {
                return Err(Error::Serde {
                    at: def.location(),
                    attribute: "tag".into(),
                    on: def.name(),
                    help: "a tag on a struct is not read: put the tag in a field, or make it an enum",
                });
            }
            if container.transparent {
                let mut kept = item.fields.iter().filter_map(|field| {
                    let on = field_name(&def.name(), field);
                    match serde::read(&field.attrs, &on, &scope.at(field)) {
                        Ok(attrs) if attrs.skip => None,
                        Ok(_) => Some(Ok(field)),
                        Err(error) => Some(Err(error)),
                    }
                });
                let field = match (kept.next(), kept.next()) {
                    (Some(field), None) => field?,
                    _ => {
                        return Err(Error::Shape {
                            at: def.location(),
                            name: def.name(),
                            help: "transparent needs exactly one field that is not skipped",
                        });
                    }
                };
                return Ok(Shape::Alias(translator.ty(scope, &field.ty)?));
            }
            Ok(match &item.fields {
                Fields::Named(_) => Shape::Struct(fields(
                    translator,
                    scope,
                    &def.name(),
                    &item.fields,
                    container.rename_all,
                    container.default,
                    used,
                )?),
                Fields::Unnamed(unnamed) if unnamed.unnamed.len() == 1 => {
                    Shape::Alias(translator.ty(scope, &unnamed.unnamed[0].ty)?)
                }
                Fields::Unnamed(unnamed) => Shape::Alias(Ts::Tuple(
                    unnamed
                        .unnamed
                        .iter()
                        .map(|field| translator.ty(scope, &field.ty))
                        .collect::<Result<_, _>>()?,
                )),
                Fields::Unit => Shape::Alias(Ts::Null),
            })
        }
        Item::Enum(item) => {
            let tagging = match (&container.tag, &container.content) {
                (None, None) => Tagging::External,
                (Some(tag), None) => Tagging::Internal { tag: tag.clone() },
                (Some(tag), Some(content)) => Tagging::Adjacent {
                    tag: tag.clone(),
                    content: content.clone(),
                },
                (None, Some(_)) => {
                    return Err(Error::Shape {
                        at: def.location(),
                        name: def.name(),
                        help: "content needs a tag beside it",
                    });
                }
            };
            let mut variants = Vec::new();
            for variant in &item.variants {
                let rust = variant.ident.unraw().to_string();
                let on = format!("{}::{rust}", def.name());
                let at = scope.at(&variant.ident);
                let attrs = serde::read(&variant.attrs, &on, &at)?;
                if attrs.skip {
                    continue;
                }
                let key = match (&attrs.rename, container.rename_all) {
                    (Some(rename), _) => rename.clone(),
                    (None, Some(case)) => case.variant(&rust),
                    (None, None) => rust.clone(),
                };
                let untagged = attrs.untagged || container.untagged;
                let data = match &variant.fields {
                    Fields::Unnamed(unnamed) if untagged && unnamed.unnamed.len() == 1 => {
                        VariantData::Untagged(translator.ty(scope, &unnamed.unnamed[0].ty)?)
                    }
                    _ if untagged => {
                        return Err(Error::Serde {
                            at,
                            attribute: "untagged".into(),
                            on,
                            help: serde::UNTAGGED_VARIANT,
                        });
                    }
                    Fields::Unit => VariantData::Unit,
                    Fields::Unnamed(unnamed) if unnamed.unnamed.len() == 1 => {
                        let ts = translator.ty(scope, &unnamed.unnamed[0].ty)?;
                        if matches!(tagging, Tagging::Internal { .. })
                            && !matches!(ts, Ts::Named(_) | Ts::Record(..) | Ts::Json)
                        {
                            return Err(Error::Shape {
                                at,
                                name: on,
                                help: "an internally tagged variant can hold only a struct or a map, which the tag joins",
                            });
                        }
                        VariantData::Newtype(ts)
                    }
                    Fields::Unnamed(unnamed) => {
                        if matches!(tagging, Tagging::Internal { .. }) {
                            return Err(Error::Shape {
                                at,
                                name: on,
                                help: "serde cannot tag a tuple variant internally: name its fields or use tag and content",
                            });
                        }
                        VariantData::Tuple(
                            unnamed
                                .unnamed
                                .iter()
                                .map(|field| translator.ty(scope, &field.ty))
                                .collect::<Result<_, _>>()?,
                        )
                    }
                    Fields::Named(_) => VariantData::Struct(fields(
                        translator,
                        scope,
                        &on,
                        &variant.fields,
                        attrs.rename_all.or(container.rename_all_fields),
                        false,
                        used,
                    )?),
                };
                variants.push(Variant {
                    name: rust,
                    key,
                    data,
                    docs: serde::docs(&variant.attrs),
                });
            }
            Ok(Shape::Enum(Enum { tagging, variants }))
        }
        _ => unreachable!("wire_type takes only structs and enums past its first check"),
    }
}

fn field_name(owner: &str, field: &syn::Field) -> String {
    match &field.ident {
        Some(ident) => format!("{owner}.{}", ident.unraw()),
        None => owner.to_owned(),
    }
}

fn fields(
    translator: &mut Translator,
    scope: &Scope,
    owner: &str,
    fields: &Fields,
    case: Option<Case>,
    all_default: bool,
    used: Use,
) -> Result<Vec<Field>, Error> {
    let mut out = Vec::new();
    for field in fields {
        let attrs = serde::read(&field.attrs, &field_name(owner, field), &scope.at(field))?;
        if attrs.skip {
            continue;
        }
        let name = field
            .ident
            .as_ref()
            .map(|ident| ident.unraw().to_string())
            .unwrap_or_default();
        let key = match (&attrs.rename, case) {
            (Some(rename), _) => rename.clone(),
            (None, Some(case)) => case.field(&name),
            (None, None) => name.clone(),
        };
        out.push(Field {
            key,
            ty: translator.ty(scope, &field.ty)?,
            optional: (used.input && (attrs.default || all_default))
                || (used.output && attrs.skip_serializing_if),
            docs: serde::docs(&field.attrs),
            name,
        });
    }
    Ok(out)
}
