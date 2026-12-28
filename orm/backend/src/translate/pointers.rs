use crate::history::{OnDelete, Pointer, Shape, Shapes};

use super::LANGUAGE;
use super::languages::LANGUAGES;
use super::texts::Texts;

/// What the texts of the open file hang on: each on its row and on its language, and goes with
/// either.
pub(crate) fn pointers(shapes: &Shapes) -> Vec<Pointer> {
    let mut pointers = Vec::new();
    for texts in shapes.all() {
        let Some((table, _)) = Texts::place_of(&texts.name) else {
            continue;
        };
        let (language, key): (Vec<String>, Vec<String>) = texts
            .primary
            .iter()
            .cloned()
            .partition(|column| column == LANGUAGE);
        pointers.push(cascade(texts, key.clone(), table, key));
        pointers.push(cascade(texts, language, LANGUAGES, vec!["code".to_owned()]));
    }
    pointers
}

fn cascade(
    texts: &Shape,
    columns: Vec<String>,
    parent: &str,
    parent_columns: Vec<String>,
) -> Pointer {
    Pointer {
        child: texts.name.clone(),
        columns,
        parent: parent.to_owned(),
        parent_columns,
        emptied: Vec::new(),
        kind: None,
        on_delete: OnDelete::Cascade,
    }
}
