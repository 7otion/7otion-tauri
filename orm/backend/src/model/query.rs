use std::marker::PhantomData;

use serde_json::Value as JsonValue;

use super::executor::Executor;
use super::field::{Field, SqlValue, UnixMs};
use super::{Model, Values, column_name};
use crate::error::{Error, Result};

const CREATED_AT: &str = "created_at";
const UPDATED_AT: &str = "updated_at";

/// SQLite takes 32,766 params in a statement; a longer list goes as one.
const MAX_BOUND_LIST: usize = 1000;

enum Condition {
    Compare(String, &'static str, SqlValue),
    In(String, Vec<SqlValue>),
    Null(String, bool),
}

impl Condition {
    /// No value equals or differs from NULL in SQL, so a null value is asked about with `IS`.
    fn compare(column: &str, operator: &'static str, value: SqlValue) -> Self {
        let column = column.to_owned();
        match (operator, value) {
            ("=", SqlValue::Null) => Self::Null(column, true),
            ("<>", SqlValue::Null) => Self::Null(column, false),
            (operator, value) => Self::Compare(column, operator, value),
        }
    }
}

pub struct Query<M> {
    conditions: Vec<Condition>,
    order: Vec<(String, &'static str)>,
    limit: Option<i64>,
    offset: Option<i64>,
    model: PhantomData<M>,
}

impl<M: Model> Default for Query<M> {
    fn default() -> Self {
        Self {
            conditions: Vec::new(),
            order: Vec::new(),
            limit: None,
            offset: None,
            model: PhantomData,
        }
    }
}

impl<M: Model> Query<M> {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn where_eq(self, column: &str, value: impl Field) -> Self {
        self.compare(column, "=", value)
    }

    pub fn where_ne(self, column: &str, value: impl Field) -> Self {
        self.compare(column, "<>", value)
    }

    pub fn where_lt(self, column: &str, value: impl Field) -> Self {
        self.compare(column, "<", value)
    }

    pub fn where_gt(self, column: &str, value: impl Field) -> Self {
        self.compare(column, ">", value)
    }

    pub fn where_in<T: Field>(mut self, column: &str, values: impl IntoIterator<Item = T>) -> Self {
        let values = values.into_iter().map(|value| value.to_sql()).collect();
        self.conditions
            .push(Condition::In(column.to_owned(), values));
        self
    }

    pub fn where_null(mut self, column: &str) -> Self {
        self.conditions
            .push(Condition::Null(column.to_owned(), true));
        self
    }

    pub fn where_not_null(mut self, column: &str) -> Self {
        self.conditions
            .push(Condition::Null(column.to_owned(), false));
        self
    }

    pub fn order_by_asc(mut self, column: &str) -> Self {
        self.order.push((column.to_owned(), "ASC"));
        self
    }

    pub fn order_by_desc(mut self, column: &str) -> Self {
        self.order.push((column.to_owned(), "DESC"));
        self
    }

    pub fn limit(mut self, count: i64) -> Self {
        self.limit = Some(count);
        self
    }

    pub fn offset(mut self, count: i64) -> Self {
        self.offset = Some(count);
        self
    }

    pub async fn all(self, db: &impl Executor) -> Result<Vec<M>> {
        let (sql, params) = self.select()?;
        let rows = db.rows(M::TABLE, &sql, params).await?;
        rows.into_iter().map(M::from_row).collect()
    }

    pub async fn first(self, db: &impl Executor) -> Result<Option<M>> {
        Ok(self.limit(1).all(db).await?.into_iter().next())
    }

    /// Every matching row, whatever the limit and offset, so a page and its total share a query.
    pub async fn count(self, db: &impl Executor) -> Result<i64> {
        let (filter, params) = self.filter()?;
        let sql = format!(
            "SELECT COUNT(*) AS \"count\" FROM {}{filter}",
            quote(M::TABLE)
        );
        let mut rows = db.rows(M::TABLE, &sql, params).await?;
        match rows.first_mut() {
            Some(row) => row.field("count"),
            None => Ok(0),
        }
    }

    /// Every matching row; refused under a limit or offset, which SQLite's DELETE does not take.
    pub async fn delete(self, db: &impl Executor) -> Result<u64> {
        if self.limit.is_some() || self.offset.is_some() {
            return Err(Error::LimitedDelete { table: M::TABLE });
        }
        let (filter, params) = self.filter()?;
        let sql = format!("DELETE FROM {}{filter}", quote(M::TABLE));
        db.execute(&sql, params).await
    }

    fn compare(mut self, column: &str, operator: &'static str, value: impl Field) -> Self {
        self.conditions
            .push(Condition::compare(column, operator, value.to_sql()));
        self
    }

    fn select(&self) -> Result<(String, Vec<SqlValue>)> {
        let (filter, mut params) = self.filter()?;
        let mut sql = format!("SELECT * FROM {}{filter}", quote(M::TABLE));
        if !self.order.is_empty() {
            let order = self
                .order
                .iter()
                .map(|(column, direction)| Ok(format!("{} {direction}", known::<M>(column)?)))
                .collect::<Result<Vec<_>>>()?;
            sql.push_str(&format!(" ORDER BY {}", order.join(", ")));
        }
        if self.limit.is_some() || self.offset.is_some() {
            sql.push_str(" LIMIT ?");
            params.push(SqlValue::Integer(self.limit.unwrap_or(-1)));
        }
        if let Some(offset) = self.offset {
            sql.push_str(" OFFSET ?");
            params.push(SqlValue::Integer(offset));
        }
        Ok((sql, params))
    }

    fn filter(&self) -> Result<(String, Vec<SqlValue>)> {
        let mut clauses = Vec::new();
        let mut params = Vec::new();
        for condition in &self.conditions {
            match condition {
                Condition::Compare(column, operator, value) => {
                    clauses.push(format!("{} {operator} ?", known::<M>(column)?));
                    params.push(value.clone());
                }
                Condition::In(column, values) if values.is_empty() => {
                    known::<M>(column)?;
                    clauses.push("0".to_owned());
                }
                Condition::In(column, values) => {
                    let (list, bound) = listed(values);
                    clauses.push(format!("{} IN ({list})", known::<M>(column)?));
                    params.extend(bound);
                }
                Condition::Null(column, is_null) => {
                    let test = if *is_null { "IS NULL" } else { "IS NOT NULL" };
                    clauses.push(format!("{} {test}", known::<M>(column)?));
                }
            }
        }
        if clauses.is_empty() {
            return Ok((String::new(), params));
        }
        Ok((format!(" WHERE {}", clauses.join(" AND ")), params))
    }
}

pub async fn find<M: Model>(db: &impl Executor, key: impl Field) -> Result<Option<M>> {
    Query::<M>::new().where_eq(M::PRIMARY, key).first(db).await
}

pub async fn create<M: Model>(db: &impl Executor, values: Values) -> Result<M> {
    let values = keyed::<M>(stamped::<M>(values, &[CREATED_AT, UPDATED_AT]));
    let columns = values
        .iter()
        .map(|(column, _)| known::<M>(column))
        .collect::<Result<Vec<_>>>()?;
    let row = if values.is_empty() {
        "DEFAULT VALUES".to_owned()
    } else {
        let marks = vec!["?"; values.len()].join(", ");
        format!("({}) VALUES ({marks})", columns.join(", "))
    };
    let sql = format!("INSERT INTO {} {row} RETURNING *", quote(M::TABLE));
    let params = values.into_iter().map(|(_, value)| value).collect();
    let created = db.write(M::TABLE, &sql, params, M::from_row).await?;
    created
        .into_iter()
        .next()
        .ok_or(Error::RowGone { table: M::TABLE })
}

/// All of the rows or none of them.
pub async fn create_many<M: Model>(db: &impl Executor, rows: Vec<Values>) -> Result<Vec<M>> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let Some(transaction) = db.begin().await? else {
        return created_each(db, rows).await;
    };
    let created = created_each(&transaction, rows).await?;
    transaction.commit().await?;
    Ok(created)
}

async fn created_each<M: Model>(db: &impl Executor, rows: Vec<Values>) -> Result<Vec<M>> {
    let mut created = Vec::with_capacity(rows.len());
    for values in rows {
        created.push(create(db, values).await?);
    }
    Ok(created)
}

pub async fn update<M: Model>(model: &M, db: &impl Executor, values: Values) -> Result<M> {
    let values = stamped::<M>(values, &[UPDATED_AT]);
    if values.is_empty() {
        let row = find::<M>(db, Raw(model.primary_value())).await?;
        return row.ok_or(Error::RowGone { table: M::TABLE });
    }
    let assignments = values
        .iter()
        .map(|(column, _)| Ok(format!("{} = ?", known::<M>(column)?)))
        .collect::<Result<Vec<_>>>()?;
    let sql = format!(
        "UPDATE {} SET {} WHERE {} = ? RETURNING *",
        quote(M::TABLE),
        assignments.join(", "),
        known::<M>(M::PRIMARY)?
    );
    let mut params: Vec<SqlValue> = values.into_iter().map(|(_, value)| value).collect();
    params.push(model.primary_value());
    let updated = db.write(M::TABLE, &sql, params, M::from_row).await?;
    updated
        .into_iter()
        .next()
        .ok_or(Error::RowGone { table: M::TABLE })
}

/// The lookup and the write share one transaction, so two calls racing for one row cannot both
/// miss it and both create it.
pub async fn update_or_create<M: Model>(
    db: &impl Executor,
    find: Values,
    set: Values,
) -> Result<M> {
    let Some(transaction) = db.begin().await? else {
        return found_or_created(db, find, set).await;
    };
    let model = found_or_created(&transaction, find, set).await?;
    transaction.commit().await?;
    Ok(model)
}

async fn found_or_created<M: Model>(db: &impl Executor, find: Values, set: Values) -> Result<M> {
    let mut query = Query::<M>::new();
    for (column, value) in &find {
        query
            .conditions
            .push(Condition::compare(column, "=", value.clone()));
    }
    if let Some(model) = query.first(db).await? {
        return update(&model, db, set).await;
    }

    let mut values = find;
    values.retain(|(column, _)| {
        !set.iter()
            .any(|(given, _)| column_name(given) == column_name(column))
    });
    values.extend(set);
    create(db, values).await
}

pub async fn delete<M: Model>(model: &M, db: &impl Executor) -> Result<()> {
    let sql = format!(
        "DELETE FROM {} WHERE {} = ?",
        quote(M::TABLE),
        known::<M>(M::PRIMARY)?
    );
    db.execute(&sql, vec![model.primary_value()]).await?;
    Ok(())
}

pub async fn delete_many<M: Model>(db: &impl Executor, models: &[M]) -> Result<u64> {
    Query::<M>::new()
        .where_in(
            M::PRIMARY,
            models.iter().map(|model| Raw(model.primary_value())),
        )
        .delete(db)
        .await
}

struct Raw(SqlValue);

impl Field for Raw {
    fn to_sql(&self) -> SqlValue {
        self.0.clone()
    }

    fn from_sql(value: SqlValue) -> std::result::Result<Self, &'static str> {
        Ok(Self(value))
    }
}

fn stamped<M: Model>(mut values: Values, stamps: &[&'static str]) -> Values {
    let now = UnixMs::now().to_sql();
    for stamp in stamps {
        let declared = M::COLUMNS
            .iter()
            .any(|column| column_name(column) == *stamp);
        let given = values
            .iter()
            .any(|(column, _)| column_name(column) == *stamp);
        if declared && !given {
            values.push((stamp, now.clone()));
        }
    }
    values
}

fn keyed<M: Model>(mut values: Values) -> Values {
    let given = values
        .iter()
        .any(|(column, _)| column_name(column) == column_name(M::PRIMARY));
    if !given && let Some(key) = M::new_key() {
        values.push((M::PRIMARY, key));
    }
    values
}

/// What stands in `IN (…)` for `values`, and its params.
fn listed(values: &[SqlValue]) -> (String, Vec<SqlValue>) {
    if values.len() > MAX_BOUND_LIST
        && let Some(json) = json_list(values)
    {
        let list = "SELECT +value FROM json_each(?)".to_owned();
        return (list, vec![SqlValue::Text(json)]);
    }
    (vec!["?"; values.len()].join(", "), values.to_vec())
}

/// None for a list with a value that JSON has no exact form for.
fn json_list(values: &[SqlValue]) -> Option<String> {
    let list = values
        .iter()
        .map(|value| match value {
            SqlValue::Null => Some(JsonValue::Null),
            SqlValue::Integer(integer) => Some(JsonValue::from(*integer)),
            SqlValue::Text(text) => Some(JsonValue::from(text.as_str())),
            SqlValue::Real(_) | SqlValue::Blob(_) => None,
        })
        .collect::<Option<Vec<_>>>()?;
    Some(JsonValue::Array(list).to_string())
}

fn known<M: Model>(column: &str) -> Result<String> {
    let name = column_name(column);
    if M::COLUMNS
        .iter()
        .any(|declared| column_name(declared) == name)
    {
        return Ok(quote(name));
    }
    Err(Error::UnknownColumn {
        table: M::TABLE,
        column: name.to_owned(),
    })
}

fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}
