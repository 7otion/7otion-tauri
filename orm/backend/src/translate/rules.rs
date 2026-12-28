use crate::history::{Shape, Shapes, TextRule};

use super::texts::Texts;
use super::{LANGUAGE, TEXT};

/// The unique rules of the open file over a translated column and others, each of which holds
/// among the translations in a language.
pub(crate) fn rules(shapes: &Shapes) -> Vec<TextRule> {
    let mut rules = Vec::new();
    for shape in shapes.all() {
        for columns in shape.unique.iter().filter(|columns| columns.len() > 1) {
            let (texts, own): (Vec<String>, Vec<String>) = columns
                .iter()
                .cloned()
                .partition(|column| texts_of(shapes, shape, column).is_some());
            if texts.is_empty() {
                continue;
            }
            rules.push(TextRule {
                table: shape.name.clone(),
                own,
                texts: texts
                    .iter()
                    .map(|column| Texts::name_of(&shape.name, column))
                    .collect(),
                language: LANGUAGE,
                text: TEXT,
            });
        }
    }
    rules
}

fn texts_of<'s>(shapes: &'s Shapes, shape: &Shape, column: &str) -> Option<&'s Shape> {
    shapes.get(&Texts::name_of(&shape.name, column))
}
