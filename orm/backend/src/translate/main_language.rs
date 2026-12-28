use sqlx::sqlite::SqliteConnection;

use crate::database::Database;
use crate::databases::HandleId;
use crate::error::{Error, Result};
use crate::history::{self, Moved, Shape, Shapes, literal};
use crate::migrate::quote;

use super::key::Key;
use super::texts::Texts;
use super::versions::Versions;
use super::{FROM, LANGUAGE, STATUS, TEXT};

/// How many of the missing texts a refusal names.
const NAMED_MISSING: i64 = 3;

const READ_MAIN: &str = "SELECT \"code\" FROM \"_translation_languages\" WHERE \"is_main\" = 1";

const HAS_LANGUAGE: &str = "SELECT EXISTS \
    (SELECT 1 FROM \"_translation_languages\" WHERE \"code\" = ? AND \"is_main\" = 0)";

const MARK_MAIN: &str = "UPDATE \"_translation_languages\" SET \"is_main\" = (\"code\" = ?1) \
    WHERE \"is_main\" = 1 OR \"code\" = ?1";

/// A translated column, in the statements that give its table another main language.
struct Column<'s> {
    table: &'s str,
    name: &'s str,
    texts: &'s str,
    key: &'s [String],
    is_unique: bool,
}

/// The main language of a file, and the one that takes its place.
struct MainLanguage<'l> {
    old: &'l str,
    new: &'l str,
}

impl Database {
    /// Makes the texts in `code` the rows' own, and those they had translations of them, as one
    /// step. Refused while one of them is missing.
    pub(crate) async fn change_main_language(&self, by: HandleId, code: &str) -> Result<Moved> {
        let teller = self.teller();
        let mut writer = self.acquire_writer().await?;
        let connection = writer.open(self.id())?;

        let is_heard = teller.listen(connection).await;
        history::begin(connection).await?;
        let changed = change(connection, self.id(), &teller.shapes, code).await;
        let ended = history::end(connection, changed).await;
        let rows = if is_heard {
            teller.heard(connection).await
        } else {
            Ok(Vec::new())
        };
        ended?;
        Ok(history::moved(teller, connection, by, rows?).await)
    }
}

async fn change(
    connection: &mut SqliteConnection,
    database: &str,
    shapes: &Shapes,
    code: &str,
) -> Result<()> {
    let has_language: bool = sqlx::query_scalar(HAS_LANGUAGE)
        .bind(code)
        .fetch_one(&mut *connection)
        .await?;
    let main: Option<String> = sqlx::query_scalar(READ_MAIN)
        .fetch_optional(&mut *connection)
        .await?;
    let (true, Some(main)) = (has_language, main) else {
        return Err(Error::NotTranslatedTo {
            database: database.to_owned(),
            language: code.to_owned(),
        });
    };
    let columns: Vec<Column> = shapes
        .all()
        .filter_map(|texts| Column::of(shapes, texts))
        .collect();
    assert_translated(connection, &columns, code).await?;

    let languages = MainLanguage {
        old: &main,
        new: code,
    };
    for column in &columns {
        languages.translate_back(connection, column).await?;
        languages.make_base(connection, column).await?;
    }
    sqlx::query(MARK_MAIN)
        .bind(code)
        .execute(connection)
        .await?;
    Ok(())
}

/// Refuses a language that lacks the translation of a base text.
async fn assert_translated(
    connection: &mut SqliteConnection,
    columns: &[Column<'_>],
    code: &str,
) -> Result<()> {
    let missing: Vec<String> = columns.iter().map(Column::missing_sql).collect();
    let sql = format!(
        "SELECT \"place\", count(*) OVER () FROM ({}) ORDER BY 1 LIMIT ?2",
        missing.join(" UNION ALL ")
    );
    let named: Vec<(String, i64)> = sqlx::query_as(&sql)
        .bind(code)
        .bind(NAMED_MISSING)
        .fetch_all(connection)
        .await?;
    let Some(&(_, count)) = named.first() else {
        return Ok(());
    };
    let mut places: Vec<String> = named.into_iter().map(|(place, _)| place).collect();
    if count > NAMED_MISSING {
        places.push("…".to_owned());
    }
    Err(Error::TextsMissing {
        language: code.to_owned(),
        count,
        places: places.join(", "),
    })
}

impl<'s> Column<'s> {
    /// None for a table that holds no texts.
    fn of(shapes: &'s Shapes, texts: &'s Shape) -> Option<Self> {
        let (table, name) = Texts::place_of(&texts.name)?;
        let shape = shapes.get(table)?;
        Some(Self {
            table: &shape.name,
            name,
            texts: &texts.name,
            key: &shape.primary,
            is_unique: shape
                .unique
                .iter()
                .any(|columns| columns.iter().any(|column| column == name)),
        })
    }

    /// The table, key and column of each base text with no translation in the language `?1`.
    fn missing_sql(&self) -> String {
        let key: Vec<String> = self.key.iter().map(|column| quote(column)).collect();
        format!(
            "SELECT {} || {} || {} AS \"place\" FROM {} WHERE {} = ?1 AND {} = 'missing'",
            literal(&format!("{} ", self.table)),
            key.join(" || '/' || "),
            literal(&format!(" {}", self.name)),
            quote(&Versions::name_of(self.table)),
            quote(LANGUAGE),
            quote(&Versions::column_of(self.name, STATUS))
        )
    }

    /// The base row `b` with its translation `f` in the language `?2`.
    fn translated_rows_sql(&self) -> String {
        format!(
            "{} AS b JOIN {} AS f ON {} AND f.{} = ?2",
            quote(self.table),
            quote(self.texts),
            Key(self.key).joins("f", "b"),
            quote(LANGUAGE)
        )
    }
}

impl MainLanguage<'_> {
    /// Makes the base texts of `column` translations of the texts in the new language, and those
    /// of a third one that were current with the base texts current with these.
    async fn translate_back(
        &self,
        connection: &mut SqliteConnection,
        column: &Column<'_>,
    ) -> Result<()> {
        let (texts, base, rows) = (
            quote(column.texts),
            quote(column.name),
            column.translated_rows_sql(),
        );
        let key = Key(column.key);
        let (language, text, from) = (quote(LANGUAGE), quote(TEXT), quote(FROM));
        self.run(
            connection,
            &format!(
                "INSERT INTO {texts} ({}, {language}, {text}, {from}) \
                 SELECT {}, ?1, b.{base}, f.{text} FROM {rows} WHERE b.{base} <> ''",
                key.names(),
                key.of("b")
            ),
        )
        .await?;
        self.run(
            connection,
            &format!(
                "UPDATE {texts} AS t SET {from} = f.{text} FROM {rows} \
                 WHERE {} AND t.{language} NOT IN (?1, ?2) \
                 AND t.{from} IS b.{base} COLLATE BINARY",
                key.joins("t", "b")
            ),
        )
        .await
    }

    /// Makes the texts of `column` in the new language its base texts.
    async fn make_base(
        &self,
        connection: &mut SqliteConnection,
        column: &Column<'_>,
    ) -> Result<()> {
        let (table, base) = (quote(column.table), quote(column.name));
        let of_row = format!(
            "FROM {} AS f WHERE {} AND f.{} = ?2",
            quote(column.texts),
            Key(column.key).joins("f", "b"),
            quote(LANGUAGE)
        );
        if column.is_unique {
            // Unique row by row as they are written, and one row's text may be another's base text.
            self.run(
                connection,
                &format!("UPDATE {table} AS b SET {base} = hex(randomblob(16)) {of_row}"),
            )
            .await?;
        }
        self.run(
            connection,
            &format!(
                "UPDATE {table} AS b SET {base} = f.{} {of_row}",
                quote(TEXT)
            ),
        )
        .await?;
        self.run(
            connection,
            &format!(
                "DELETE FROM {} WHERE {} = ?2",
                quote(column.texts),
                quote(LANGUAGE)
            ),
        )
        .await
    }

    /// Runs `sql`, where `?1` is the old main language and `?2` the new one.
    async fn run(&self, connection: &mut SqliteConnection, sql: &str) -> Result<()> {
        sqlx::query(sql)
            .bind(self.old)
            .bind(self.new)
            .execute(connection)
            .await?;
        Ok(())
    }
}
