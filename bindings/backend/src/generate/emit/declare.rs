//! Type expressions and `export type` declarations.

use crate::generate::model::{Field, Shape, Tagging, Ts, VariantData, WireType};

use super::{WIDTH, doc, key, literal};

/// `ts` as TypeScript; `readonly` marks every list in it, as an argument's are.
pub fn expr(ts: &Ts, readonly: bool) -> String {
    match ts {
        Ts::Number => "number".into(),
        Ts::Boolean => "boolean".into(),
        Ts::String => "string".into(),
        Ts::Null => "null".into(),
        Ts::Void => "void".into(),
        Ts::Json => "Json".into(),
        Ts::Nullable(inner) if matches!(**inner, Ts::Nullable(_) | Ts::Null | Ts::Json) => {
            expr(inner, readonly)
        }
        Ts::Nullable(inner) => format!("{} | null", expr(inner, readonly)),
        Ts::Array(inner) => {
            let element = expr(inner, readonly);
            let element = if needs_parens(&element) {
                format!("({element})")
            } else {
                element
            };
            match readonly {
                true => format!("readonly {element}[]"),
                false => format!("{element}[]"),
            }
        }
        Ts::Tuple(items) => {
            let items: Vec<String> = items.iter().map(|item| expr(item, readonly)).collect();
            match readonly {
                true => format!("readonly [{}]", items.join(", ")),
                false => format!("[{}]", items.join(", ")),
            }
        }
        Ts::Record(key, value) => {
            format!("Record<{}, {}>", expr(key, readonly), expr(value, readonly))
        }
        Ts::Named(found) => found.name.clone(),
        Ts::Verbatim(text) => text.clone(),
    }
}

/// An element type that `[]` would bind to only in part.
fn needs_parens(text: &str) -> bool {
    let mut depth = 0i32;
    for ch in text.chars() {
        match ch {
            '<' | '(' | '[' | '{' => depth += 1,
            '>' | ')' | ']' | '}' => depth -= 1,
            ' ' if depth == 0 => return true,
            _ => {}
        }
    }
    false
}

/// `export type Name = …;`, after its doc comment.
pub fn declaration(wire: &WireType) -> String {
    let mut out = doc(wire.docs.as_deref(), "");
    let name = &wire.name;
    match &wire.shape {
        Shape::Alias(ts) => out.push_str(&format!("export type {name} = {};\n", expr(ts, false))),
        Shape::Struct(fields) if fields.is_empty() => {
            out.push_str(&format!("export type {name} = Record<string, never>;\n"));
        }
        Shape::Struct(fields) => {
            out.push_str(&format!("export type {name} = {{\n"));
            out.push_str(&field_lines(fields, "\t"));
            out.push_str("};\n");
        }
        Shape::Enum(shape) => {
            let members: Vec<Member> = shape
                .variants
                .iter()
                .map(|variant| member(&shape.tagging, &variant.key, &variant.data))
                .collect();
            out.push_str(&union(name, &members));
        }
    }
    out
}

fn field_lines(fields: &[Field], indent: &str) -> String {
    let mut out = String::new();
    for field in fields {
        out.push_str(&doc(field.docs.as_deref(), indent));
        out.push_str(&format!("{indent}{};\n", field_text(field)));
    }
    out
}

fn field_text(field: &Field) -> String {
    let mark = if field.optional { "?" } else { "" };
    format!("{}{mark}: {}", key(&field.key), expr(&field.ty, false))
}

/// One member of an enum's union: a literal, or an object given as its entries.
enum Member {
    Text(String),
    Object {
        entries: Vec<String>,
        /// A type joined to the object with `&`.
        joined: Option<String>,
    },
}

fn member(tagging: &Tagging, name: &str, data: &VariantData) -> Member {
    if let VariantData::Untagged(ts) = data {
        return Member::Text(untagged(ts));
    }
    let tag = |tag: &str| format!("{}: {}", key(tag), literal(name));
    let object = |entries: Vec<String>| Member::Object {
        entries,
        joined: None,
    };
    match tagging {
        Tagging::External => match data {
            VariantData::Unit => Member::Text(literal(name)),
            _ => object(vec![format!("{}: {}", key(name), content(data))]),
        },
        Tagging::Internal { tag: field } => match data {
            VariantData::Unit => object(vec![tag(field)]),
            VariantData::Struct(fields) => object(
                [tag(field)]
                    .into_iter()
                    .chain(fields.iter().map(field_text))
                    .collect(),
            ),
            VariantData::Newtype(ts) => Member::Object {
                entries: vec![tag(field)],
                joined: Some(expr(ts, false)),
            },
            VariantData::Tuple(_) | VariantData::Untagged(_) => object(vec![tag(field)]),
        },
        Tagging::Adjacent {
            tag: field,
            content: inner,
        } => match data {
            VariantData::Unit => object(vec![tag(field)]),
            _ => object(vec![
                tag(field),
                format!("{}: {}", key(inner), content(data)),
            ]),
        },
    }
}

/// An untagged variant's value. `string & {}` accepts any string, as `string` does, while
/// editors still offer the union's literals.
fn untagged(ts: &Ts) -> String {
    match ts {
        Ts::String => "(string & {})".into(),
        _ => expr(ts, false),
    }
}

/// What a variant holds, on one line.
fn content(data: &VariantData) -> String {
    match data {
        VariantData::Unit => "null".into(),
        VariantData::Newtype(ts) | VariantData::Untagged(ts) => expr(ts, false),
        VariantData::Tuple(items) => expr(&Ts::Tuple(items.clone()), false),
        VariantData::Struct(fields) => {
            inline_object(&fields.iter().map(field_text).collect::<Vec<_>>())
        }
    }
}

fn inline_object(entries: &[String]) -> String {
    match entries.is_empty() {
        true => "Record<string, never>".into(),
        false => format!("{{ {} }}", entries.join("; ")),
    }
}

impl Member {
    fn line(&self) -> String {
        match self {
            Member::Text(text) => text.clone(),
            Member::Object { entries, joined } => {
                let object = inline_object(entries);
                match joined {
                    Some(joined) => format!("{object} & {joined}"),
                    None => object,
                }
            }
        }
    }

    /// The member as `\t| …` lines, broken over several when one would be too long.
    fn lines(&self) -> String {
        let line = format!("\t| {}", self.line());
        if line.len() <= WIDTH {
            return format!("{line}\n");
        }
        match self {
            Member::Text(_) => format!("{line}\n"),
            Member::Object { entries, joined } => {
                let mut out = String::from("\t| {\n");
                for entry in entries {
                    out.push_str(&format!("\t\t{entry};\n"));
                }
                match joined {
                    Some(joined) => out.push_str(&format!("\t}} & {joined}\n")),
                    None => out.push_str("\t}\n"),
                }
                out
            }
        }
    }
}

fn union(name: &str, members: &[Member]) -> String {
    if members.is_empty() {
        return format!("export type {name} = never;\n");
    }
    let joined: Vec<String> = members.iter().map(Member::line).collect();
    let single = format!("export type {name} = {};\n", joined.join(" | "));
    if single.len() <= WIDTH + 1 {
        return single;
    }
    let mut out = format!("export type {name} =\n");
    for member in members {
        out.push_str(&member.lines());
    }
    out.pop();
    out.push_str(";\n");
    out
}
