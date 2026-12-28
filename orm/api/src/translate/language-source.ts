import type { SqlWriter } from '../sql/sql-writer';
import { translatedTable, type TranslationLayout } from './layout';

/** A language tables are read in. */
export class LanguageSource {
	constructor(
		readonly code: string,
		readonly layout: TranslationLayout,
	) {}

	/** What `table` is read from in a FROM or a JOIN: its rows in the language, under its own name, or itself where it is not translated. */
	write(table: string, writer: SqlWriter): string {
		const name = writer.identifier(table);
		const translated = translatedTable(this.layout, table);
		if (!translated) return name;

		const view = writer.identifier(translated.versions);
		const language = writer.identifier(this.layout.columns.language);
		return `(SELECT * FROM ${view} WHERE ${language} = ${writer.bind(this.code)}) AS ${name}`;
	}
}
