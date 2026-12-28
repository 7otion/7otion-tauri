use super::*;
use crate::migrate::{Layout, Table, quote};

/// A file whose translated tables a migration changed, with what the migrations made of them.
pub(super) struct Reshaped {
    pub(super) database: Arc<Database>,
    layout: Layout,
    _databases: Databases,
    _directory: TempDirectory,
}

impl Reshaped {
    /// The tables `before` makes, filled with `fill` in three languages, after `up` ran on them and
    /// after a second open.
    pub(super) async fn of(
        name: &str,
        before: fn() -> Migrations,
        fill: &str,
        up: impl Fn(&mut Schema),
    ) -> Self {
        let directory = TempDirectory::new(&format!("translated-{name}"));
        let (databases, database) = open(&directory, before()).await;
        if !named(&database, "_translation_languages").await.is_empty() {
            let add = ADD_LANGUAGES.replace("INSERT", "INSERT OR IGNORE");
            exec(&database, &add).await.unwrap();
        }
        exec(&database, fill).await.unwrap();
        databases.close(database.id()).await.unwrap();

        let set = || then(before(), "reshape", &up);
        session(&directory, set()).await.unwrap();
        let (databases, database) = open(&directory, set()).await;
        let reshaped = Self {
            database,
            layout: set().layout,
            _databases: databases,
            _directory: directory,
        };
        reshaped.check().await;
        reshaped
    }

    pub(super) async fn strings(&self, sql: &str) -> Vec<String> {
        strings(&self.database, sql).await
    }

    /// The translations of a column given as `table$column`: `key language text<from`.
    pub(super) async fn texts(&self, place: &str) -> Vec<String> {
        let table = format!("_translation_texts_{place}");
        let key = quote(&self.layout.tables[&table].primary[0]);
        self.strings(&format!(
            "SELECT {key} || ' ' || \"$language\" || ' ' || \"$text\" || '<' || coalesce(\"$from\", '-') \
             FROM {} ORDER BY 1",
            quote(&table)
        ))
        .await
    }

    /// Every shown text is the translation or the base text, and every translation has its row
    /// and its language.
    pub(super) async fn check(&self) {
        for table in self.layout.tables.values() {
            for column in table.columns.iter().filter(|column| column.translated) {
                self.check_texts(table, &column.name).await;
            }
            self.check_copied(table).await;
        }
    }

    /// The columns beside a translated one in an index are as the row has them.
    async fn check_copied(&self, table: &Table) {
        let shown = format!("_translation_shown_{}", table.name);
        let Some(held) = self.layout.tables.get(&shown) else {
            return;
        };
        let copied = table.columns.iter().filter(|column| {
            !column.translated
                && !table.primary.contains(&column.name)
                && held.column(&column.name).is_some()
        });
        for name in copied.map(|column| quote(&column.name)) {
            let differing = format!(
                "SELECT s.\"$language\" FROM {} AS s JOIN {} AS b ON ({}) = ({}) \
                 WHERE s.{name} IS NOT b.{name} COLLATE BINARY",
                quote(&shown),
                quote(&table.name),
                of("s", table),
                of("b", table)
            );
            assert_eq!(self.strings(&differing).await, [""; 0], "{name}");
        }
    }

    async fn check_texts(&self, table: &Table, column: &str) {
        let texts = quote(&format!("_translation_texts_{}${column}", table.name));
        let shown = format!("_translation_shown_{}", table.name);
        let base = quote(&table.name);
        let column_name = quote(column);
        let keys: Vec<String> = table.primary.iter().map(|key| quote(key)).collect();
        let keys = keys.join(", ");

        let stray = format!(
            "SELECT \"$text\" FROM {texts} WHERE ({keys}) NOT IN (SELECT {keys} FROM {base}) \
             OR \"$language\" NOT IN (SELECT code FROM _translation_languages WHERE is_main = 0)"
        );
        assert_eq!(self.strings(&stray).await, [""; 0], "{texts}");

        let is_shown = self
            .layout
            .tables
            .get(&shown)
            .is_some_and(|shown| shown.column(column).is_some());
        if !is_shown {
            return;
        }
        let (text_key, base_key) = (of("t", table), of("b", table));
        let wanted = format!(
            "SELECT {base_key}, l.code AS \"$language\", coalesce((SELECT \"$text\" FROM {texts} AS t \
             WHERE ({text_key}) = ({base_key}) AND t.\"$language\" = l.code), b.{column_name}) \
             COLLATE BINARY FROM {base} AS b JOIN _translation_languages AS l WHERE l.is_main = 0"
        );
        let held = format!(
            "SELECT {keys}, \"$language\", {column_name} COLLATE BINARY FROM {}",
            quote(&shown)
        );
        for (one, other) in [(&wanted, &held), (&held, &wanted)] {
            let differing = format!(
                "SELECT \"$language\" FROM (SELECT * FROM ({one}) EXCEPT SELECT * FROM ({other}))"
            );
            assert_eq!(self.strings(&differing).await, [""; 0], "{one}");
        }
    }
}

/// `set`, and after it a migration that is only `up`.
pub(super) fn then(
    mut set: Migrations,
    name: &'static str,
    up: impl FnOnce(&mut Schema),
) -> Migrations {
    let mut schema = Schema::new(name, std::mem::take(&mut set.layout));
    up(&mut schema);
    let (layout, planned) = schema.finish();
    set.layout = layout;
    set.planned.push(planned);
    set
}

/// The key of `row`, a row of `table`.
fn of(row: &str, table: &Table) -> String {
    let columns: Vec<String> = table
        .primary
        .iter()
        .map(|key| format!("{row}.{}", quote(key)))
        .collect();
    columns.join(", ")
}
