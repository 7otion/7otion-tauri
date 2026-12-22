//! The serde attributes that change what JSON a type reads or writes.

use syn::meta::ParseNestedMeta;
use syn::{Attribute, Expr, Lit, LitStr, Meta, Token};

use super::error::Error;
use super::model::Location;

/// A `rename_all` rule, applied exactly as serde applies it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Case {
    Lower,
    Upper,
    Pascal,
    Camel,
    Snake,
    ScreamingSnake,
    Kebab,
    ScreamingKebab,
}

impl Case {
    pub fn parse(name: &str) -> Option<Self> {
        Some(match name {
            "lowercase" => Self::Lower,
            "UPPERCASE" => Self::Upper,
            "PascalCase" => Self::Pascal,
            "camelCase" => Self::Camel,
            "snake_case" => Self::Snake,
            "SCREAMING_SNAKE_CASE" => Self::ScreamingSnake,
            "kebab-case" => Self::Kebab,
            "SCREAMING-KEBAB-CASE" => Self::ScreamingKebab,
            _ => return None,
        })
    }

    /// A variant's name, written in PascalCase in Rust.
    pub fn variant(self, name: &str) -> String {
        match self {
            Self::Pascal => name.to_owned(),
            Self::Lower => name.to_ascii_lowercase(),
            Self::Upper => name.to_ascii_uppercase(),
            Self::Camel => lower_first(name),
            Self::Snake => {
                let mut snake = String::new();
                for (index, ch) in name.char_indices() {
                    if index > 0 && ch.is_uppercase() {
                        snake.push('_');
                    }
                    snake.push(ch.to_ascii_lowercase());
                }
                snake
            }
            Self::ScreamingSnake => Self::Snake.variant(name).to_ascii_uppercase(),
            Self::Kebab => Self::Snake.variant(name).replace('_', "-"),
            Self::ScreamingKebab => Self::ScreamingSnake.variant(name).replace('_', "-"),
        }
    }

    /// A field's name, written in snake_case in Rust.
    pub fn field(self, name: &str) -> String {
        match self {
            Self::Lower | Self::Snake => name.to_owned(),
            Self::Upper | Self::ScreamingSnake => name.to_ascii_uppercase(),
            Self::Pascal => {
                let mut pascal = String::new();
                let mut capitalize = true;
                for ch in name.chars() {
                    if ch == '_' {
                        capitalize = true;
                    } else if capitalize {
                        pascal.push(ch.to_ascii_uppercase());
                        capitalize = false;
                    } else {
                        pascal.push(ch);
                    }
                }
                pascal
            }
            Self::Camel => lower_first(&Self::Pascal.field(name)),
            Self::Kebab => name.replace('_', "-"),
            Self::ScreamingKebab => name.to_ascii_uppercase().replace('_', "-"),
        }
    }
}

fn lower_first(name: &str) -> String {
    let mut chars = name.chars();
    match chars.next() {
        Some(first) => first.to_ascii_lowercase().to_string() + chars.as_str(),
        None => String::new(),
    }
}

/// The serde attributes of one container, variant or field. Serde itself rejects an attribute
/// in the wrong place, so one reading serves all three.
#[derive(Default)]
pub struct Attrs {
    pub rename: Option<String>,
    pub rename_all: Option<Case>,
    pub rename_all_fields: Option<Case>,
    pub tag: Option<String>,
    pub content: Option<String>,
    pub untagged: bool,
    pub transparent: bool,
    /// `from` or `try_from`.
    pub from: Option<syn::Type>,
    pub into: Option<syn::Type>,
    pub default: bool,
    pub skip: bool,
    pub skip_serializing_if: bool,
}

pub const UNTAGGED_VARIANT: &str = "only a newtype variant can be untagged, adding the one type it holds to the union: \
     give the variant one field, or tag it";
const FLATTEN: &str =
    "the keys of a flattened field are known only at run time: write the fields out";
const WITH: &str =
    "a hand-written (de)serializer decides the JSON: give the field a type that serializes as it";
const ONE_SIDED: &str = "the type would read and write different keys: use skip, or neither";
const RENAME_SIDES: &str =
    "the type would read and write different names: give one name for both directions";
const UNSUPPORTED: &str = "the generator does not read it";

/// Reads every `#[serde(...)]` of `attrs`. `on` names the item for errors.
pub fn read(attrs: &[Attribute], on: &str, at: &Location) -> Result<Attrs, Error> {
    let mut out = Attrs::default();
    let mut refused: Option<(String, &'static str)> = None;
    for attr in attrs.iter().filter(|attr| attr.path().is_ident("serde")) {
        let parsed = attr.parse_nested_meta(|meta| {
            let Some(ident) = meta.path.get_ident().map(|ident| ident.to_string()) else {
                skip(&meta)?;
                refused.get_or_insert((path_text(&meta.path), UNSUPPORTED));
                return Ok(());
            };
            match ident.as_str() {
                "rename" => match sided(&meta)? {
                    Sided::Same(name) => out.rename = Some(name),
                    Sided::Different => {
                        refused.get_or_insert((ident, RENAME_SIDES));
                    }
                },
                "rename_all" | "rename_all_fields" => match sided(&meta)? {
                    Sided::Same(name) => {
                        let Some(case) = Case::parse(&name) else {
                            return Err(meta.error(format!("unknown case {name:?}")));
                        };
                        if ident == "rename_all" {
                            out.rename_all = Some(case);
                        } else {
                            out.rename_all_fields = Some(case);
                        }
                    }
                    Sided::Different => {
                        refused.get_or_insert((ident, RENAME_SIDES));
                    }
                },
                "tag" => out.tag = Some(string(&meta)?),
                "content" => out.content = Some(string(&meta)?),
                "untagged" => out.untagged = true,
                "transparent" => out.transparent = true,
                "from" | "try_from" => out.from = Some(parse_type(&meta)?),
                "into" => out.into = Some(parse_type(&meta)?),
                "default" => {
                    skip(&meta)?;
                    out.default = true;
                }
                "skip" => out.skip = true,
                "skip_serializing_if" => {
                    skip(&meta)?;
                    out.skip_serializing_if = true;
                }
                "skip_serializing" | "skip_deserializing" => {
                    refused.get_or_insert((ident, ONE_SIDED));
                }
                "flatten" => {
                    refused.get_or_insert((ident, FLATTEN));
                }
                "with" | "serialize_with" | "deserialize_with" => {
                    skip(&meta)?;
                    refused.get_or_insert((ident, WITH));
                }
                "alias"
                | "bound"
                | "borrow"
                | "crate"
                | "deny_unknown_fields"
                | "expecting"
                | "other" => skip(&meta)?,
                _ => {
                    skip(&meta)?;
                    refused.get_or_insert((ident, UNSUPPORTED));
                }
            }
            Ok(())
        });
        if let Err(error) = parsed {
            return Err(Error::Parse {
                at: at.clone(),
                message: format!("#[serde] on {on}: {error}"),
            });
        }
    }
    match refused {
        Some((attribute, help)) => Err(Error::Serde {
            at: at.clone(),
            attribute,
            on: on.to_owned(),
            help,
        }),
        None => Ok(out),
    }
}

enum Sided {
    Same(String),
    Different,
}

/// `name = "x"`, or `name(serialize = "x", deserialize = "y")`.
fn sided(meta: &ParseNestedMeta) -> syn::Result<Sided> {
    if meta.input.peek(Token![=]) {
        return Ok(Sided::Same(string(meta)?));
    }
    let mut serialize = None;
    let mut deserialize = None;
    meta.parse_nested_meta(|side| {
        let value = string(&side)?;
        if side.path.is_ident("serialize") {
            serialize = Some(value);
        } else if side.path.is_ident("deserialize") {
            deserialize = Some(value);
        }
        Ok(())
    })?;
    match (serialize, deserialize) {
        (Some(a), Some(b)) if a == b => Ok(Sided::Same(a)),
        _ => Ok(Sided::Different),
    }
}

fn string(meta: &ParseNestedMeta) -> syn::Result<String> {
    Ok(meta.value()?.parse::<LitStr>()?.value())
}

fn parse_type(meta: &ParseNestedMeta) -> syn::Result<syn::Type> {
    let text = string(meta)?;
    syn::parse_str(&text).map_err(|error| meta.error(format!("{text:?} is not a type: {error}")))
}

/// Consumes whatever value an attribute carries.
fn skip(meta: &ParseNestedMeta) -> syn::Result<()> {
    if meta.input.peek(Token![=]) {
        meta.value()?.parse::<Expr>()?;
    } else if meta.input.peek(syn::token::Paren) {
        meta.parse_nested_meta(|inner| skip(&inner))?;
    }
    Ok(())
}

fn path_text(path: &syn::Path) -> String {
    path.segments
        .iter()
        .map(|segment| segment.ident.to_string())
        .collect::<Vec<_>>()
        .join("::")
}

/// The doc comment of an item, without the space after each `///`.
pub fn docs(attrs: &[Attribute]) -> Option<String> {
    let lines: Vec<String> = attrs
        .iter()
        .filter_map(|attr| match &attr.meta {
            Meta::NameValue(pair) if pair.path.is_ident("doc") => match &pair.value {
                Expr::Lit(expr) => match &expr.lit {
                    Lit::Str(text) => Some(text.value()),
                    _ => None,
                },
                _ => None,
            },
            _ => None,
        })
        .map(|line| {
            line.strip_prefix(' ')
                .unwrap_or(&line)
                .trim_end()
                .to_owned()
        })
        .collect();
    (!lines.is_empty()).then(|| lines.join("\n"))
}

/// Which of serde's traits the item derives.
#[derive(Debug, Clone, Copy, Default)]
pub struct Derives {
    pub serialize: bool,
    pub deserialize: bool,
}

pub fn derives(attrs: &[Attribute]) -> Derives {
    let mut out = Derives::default();
    for attr in attrs.iter().filter(|attr| attr.path().is_ident("derive")) {
        let _ = attr.parse_nested_meta(|meta| {
            if let Some(last) = meta.path.segments.last() {
                if last.ident == "Serialize" {
                    out.serialize = true;
                } else if last.ident == "Deserialize" {
                    out.deserialize = true;
                }
            }
            Ok(())
        });
    }
    out
}
