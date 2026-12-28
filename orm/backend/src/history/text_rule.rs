use sqlx::sqlite::SqliteConnection;

use crate::error::Result;
use crate::model::SqlValue;

use super::item::Item;
use super::items::Items;
use super::rows::{Rows, StoredRow, key_of};
use super::shape::{Shape, Shapes};

/// A unique rule over columns of a table and texts of its rows that are kept in tables of their
/// own, by the row's key and a language: within a language, no two rows have the same in all of
/// them. No index of those tables holds it.
#[derive(Clone, Debug)]
pub(crate) struct TextRule {
    pub(crate) table: String,
    /// The columns the row itself holds.
    pub(crate) own: Vec<String>,
    /// The tables of the texts.
    pub(crate) texts: Vec<String>,
    /// The column of those that names the language, and the one that holds the text.
    pub(crate) language: &'static str,
    pub(crate) text: &'static str,
}

/// The row that has what an item would take.
pub(crate) struct Rival<'s> {
    /// Its text, by the table and the key of that: without it the rule is kept.
    pub(crate) texts: &'s Shape,
    pub(crate) key: Vec<SqlValue>,
    /// What it holds in the item's table.
    pub(crate) held: Option<StoredRow>,
}

/// A row of the table in one language.
struct Place {
    key: Vec<SqlValue>,
    language: SqlValue,
}

impl TextRule {
    /// Whether setting `columns` of a row of `shape` may take what another has.
    pub(crate) fn is_met_by(&self, shape: &Shape, columns: &StoredRow) -> bool {
        if self.is_of(shape) {
            self.own.iter().any(|column| columns.contains_key(column))
        } else {
            self.texts.contains(&shape.name) && columns.contains_key(self.text)
        }
    }

    pub(crate) fn is_of(&self, shape: &Shape) -> bool {
        self.table == shape.name
    }

    /// The first row that has, once the plan is carried out, what `item` gives its row.
    pub(crate) async fn rival<'s>(
        &self,
        connection: &mut SqliteConnection,
        shapes: &'s Shapes,
        items: &Items<'s>,
        item: &Item<'s>,
    ) -> Result<Option<Rival<'s>>> {
        for place in self.places(connection, shapes, items, item).await? {
            let Some(taken) = self.held(connection, shapes, items, &place).await? else {
                continue;
            };
            for texts in self.texts.iter().filter_map(|texts| shapes.get(texts)) {
                for other in self.sharing(connection, items, texts, &place).await? {
                    if self.held(connection, shapes, items, &other).await?.as_ref() != Some(&taken)
                    {
                        continue;
                    }
                    let key = self.text_key(texts, &other);
                    let held = if self.is_of(item.shape) {
                        items.planned(connection, item.shape, &other.key).await?
                    } else {
                        let own = self.text_key(item.shape, &other);
                        items.planned(connection, item.shape, &own).await?
                    };
                    return Ok(Some(Rival { texts, key, held }));
                }
            }
        }
        Ok(None)
    }

    /// Where `item` may take what another row has: its row, in the languages it is about. A text
    /// the plan sets itself is met with that text.
    async fn places<'s>(
        &self,
        connection: &mut SqliteConnection,
        shapes: &'s Shapes,
        items: &Items<'s>,
        item: &Item<'s>,
    ) -> Result<Vec<Place>> {
        let Some(row) = item.result() else {
            return Ok(Vec::new());
        };
        if self.texts.contains(&item.shape.name) {
            let place = self.place_of(item.shape, &row);
            let is_set = item.sets_any(&item.shape.primary)
                || item.sets_any(std::slice::from_ref(&self.text.to_owned()));
            return Ok(is_set.then_some(place).into_iter().collect());
        }
        if !self.is_of(item.shape) || !item.sets_any(&self.own) {
            return Ok(Vec::new());
        }
        let Some(texts) = self.texts.first().and_then(|texts| shapes.get(texts)) else {
            return Ok(Vec::new());
        };
        let held = Rows(connection)
            .matching(texts, &item.shape.primary, &item.key)
            .await?;
        let places = held.iter().map(|text| Place {
            key: key_of(item.shape, &row),
            language: text.get(self.language).cloned().unwrap_or(SqlValue::Null),
        });
        Ok(places
            .filter(|place| {
                items
                    .arriving(texts, &self.text_key(texts, place))
                    .is_none()
            })
            .collect())
    }

    /// The other places whose text in `texts` is that of `place`, now or by the plan.
    async fn sharing<'s>(
        &self,
        connection: &mut SqliteConnection,
        items: &Items<'s>,
        texts: &Shape,
        place: &Place,
    ) -> Result<Vec<Place>> {
        let key = self.text_key(texts, place);
        let Some(own) = items.planned(connection, texts, &key).await? else {
            return Ok(Vec::new());
        };
        let columns = [self.language.to_owned(), self.text.to_owned()];
        let values = columns.each_ref().map(|column| own[column].clone());
        let mut rows = Rows(connection).matching(texts, &columns, &values).await?;
        rows.extend(
            items
                .iter()
                .filter(|item| item.shape.name == texts.name)
                .filter_map(Item::result)
                .filter(|row| texts.agree(&columns, Some(row), Some(&own))),
        );
        rows.retain(|row| !texts.agree(&texts.primary, Some(row), Some(&own)));
        Ok(rows.iter().map(|row| self.place_of(texts, row)).collect())
    }

    /// What the rule holds of a place once the plan is carried out; none where a part of it is
    /// not there.
    async fn held<'s>(
        &self,
        connection: &mut SqliteConnection,
        shapes: &'s Shapes,
        items: &Items<'s>,
        place: &Place,
    ) -> Result<Option<Vec<SqlValue>>> {
        let Some(shape) = shapes.get(&self.table) else {
            return Ok(None);
        };
        let row = items.planned(connection, shape, &place.key).await?;
        let Some(mut held) = row.and_then(|row| shape.folded_in(&row, &self.own)) else {
            return Ok(None);
        };
        for texts in self.texts.iter().filter_map(|texts| shapes.get(texts)) {
            let key = self.text_key(texts, place);
            let row = items.planned(connection, texts, &key).await?;
            let text = row.and_then(|row| texts.folded_in(&row, &[self.text.to_owned()]));
            let Some(text) = text else {
                return Ok(None);
            };
            held.extend(text);
        }
        Ok(Some(held))
    }

    fn place_of(&self, texts: &Shape, row: &StoredRow) -> Place {
        let mut key = key_of(texts, row);
        let at = texts.primary.iter().position(|name| name == self.language);
        let language = at.map_or(SqlValue::Null, |at| key.remove(at));
        Place { key, language }
    }

    /// The key of the text of `place` in `texts`, which has the language at its end.
    fn text_key(&self, texts: &Shape, place: &Place) -> Vec<SqlValue> {
        debug_assert_eq!(
            texts.primary.last().map(String::as_str),
            Some(self.language)
        );
        let mut key = place.key.clone();
        key.push(place.language.clone());
        key
    }
}
