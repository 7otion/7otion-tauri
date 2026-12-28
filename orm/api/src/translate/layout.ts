import { OrmError } from '../errors';
import type { ModelRef } from '../model/types';

/** Whether a text has a translation, and whether that was made from the base text as it is now. */
export type TranslationStatus = 'missing' | 'current' | 'outdated';

/** What a file translates, as the crate tells it when the file opens: every name to read and write by. */
export interface TranslationLayout {
	languages: LanguagesLayout;
	/** The columns the crate adds to the key in a texts table; the view has `language` too. */
	columns: { language: string; text: string; from: string };
	/** By the name of the app's table. */
	tables: Readonly<Record<string, TranslatedTable>>;
}

/** The table of the languages, its columns, and what it held when the file opened. */
export interface LanguagesLayout {
	table: string;
	/** Rises in the order the languages were added. */
	id: string;
	code: string;
	isMain: string;
	main: string | null;
	/** The main one, then the others as they were added. */
	all: readonly string[];
}

export interface TranslatedTable {
	/** The view of its rows in each language but the main one. */
	versions: string;
	/** By the name of the translated column. */
	columns: Readonly<Record<string, TranslatedColumn>>;
}

/** The table of a column's texts, and its own columns in the view. */
export interface TranslatedColumn {
	texts: string;
	/** What a model holds the text to show under, which the view has under the column's name. */
	shown: string;
	text: string;
	from: string;
	status: string;
}

/** SQLite tells names apart without their case, and a model may write its table's otherwise. */
export function translatedTable(
	layout: TranslationLayout,
	table: string,
): TranslatedTable | undefined {
	const [, found] =
		Object.entries(layout.tables).find(
			([name]) => name.toLowerCase() === table.toLowerCase(),
		) ?? [];
	return found;
}

/** The table `modelClass` reads, as the file translates it; refuses one it does not. */
export function requireTranslatedTable(
	layout: TranslationLayout,
	{ name, table }: ModelRef<any>,
): TranslatedTable {
	const translated = translatedTable(layout, table.name);
	if (translated) return translated;
	throw new OrmError(
		`[orm] ${name} has no translated column, so it has no translations. Mark a text column of ` +
			`${table.name} with translated() in a migration.`,
	);
}

/** The names of the translations of `column`; refuses one that is not translated. */
export function requireTranslated(
	layout: TranslationLayout,
	modelClass: ModelRef<any>,
	column: string,
): TranslatedColumn {
	const { columns } = requireTranslatedTable(layout, modelClass);
	if (Object.hasOwn(columns, column)) return columns[column]!;
	throw new OrmError(
		`[orm] ${modelClass.name}.${column} is not translated, so it has no translations. Name one ` +
			`that is: ${Object.keys(columns).join(', ')}.`,
	);
}

/** A column of one of the app's tables, and the names of its translations. */
export interface TranslatedPlace {
	table: string;
	column: string;
	names: TranslatedColumn;
}

/** The app's column whose texts are in the table `texts`; undefined for any other table. */
export function translatedIn(
	layout: TranslationLayout,
	texts: string,
): TranslatedPlace | undefined {
	for (const [table, { columns }] of Object.entries(layout.tables)) {
		for (const [column, names] of Object.entries(columns)) {
			if (names.texts === texts) return { table, column, names };
		}
	}
	return undefined;
}
