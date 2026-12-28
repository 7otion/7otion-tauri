import type { Statement, StatementSource, Value } from '../database/statement';
import type { Values } from '../sql/insert';
import { SqlWriter } from '../sql/sql-writer';
import type { TranslatedPlace, TranslationLayout } from './layout';

/** The names of the tables a text is made from, in the statement. */
const ROW = 'row';
const LANGUAGE = 'language';

/**
 * Writes the translation of one column of a row, made from the base text the row has as it runs.
 * It writes nothing for a row or a language that is not there.
 */
export class TextUpsert implements StatementSource {
	constructor(
		private readonly layout: TranslationLayout,
		private readonly place: TranslatedPlace,
		/** The row's, encoded. */
		private readonly key: Values,
		private readonly code: string,
		private readonly text: Value,
	) {}

	toStatement(): Statement {
		const { columns, languages } = this.layout;
		const { table, names } = this.place;
		const writer = new SqlWriter();
		const { language, text, from } = columns;
		const keys = Object.keys(this.key);
		const written = [text, from].map(name => writer.identifier(name));

		return writer.statement([
			`INSERT INTO ${writer.identifier(names.texts)}`,
			`(${writer.identifiers([...keys, language, text, from])})`,
			`SELECT ${this.selected(writer)}`,
			`FROM ${writer.identifier(table)} AS ${writer.identifier(ROW)}`,
			`JOIN ${writer.identifier(languages.table)} AS ${writer.identifier(LANGUAGE)}`,
			`WHERE ${this.found(writer)}`,
			`ON CONFLICT (${writer.identifiers([...keys, language])}) DO UPDATE SET`,
			written.map(name => `${name} = excluded.${name}`).join(', '),
		]);
	}

	private selected(writer: SqlWriter): string {
		return [
			...Object.keys(this.key).map(name =>
				writer.identifier(`${ROW}.${name}`),
			),
			writer.identifier(`${LANGUAGE}.${this.layout.languages.code}`),
			writer.bind(this.text),
			writer.identifier(`${ROW}.${this.place.column}`),
		].join(', ');
	}

	private found(writer: SqlWriter): string {
		const { code, isMain } = this.layout.languages;
		const equal = (name: string, value: Value) =>
			`${writer.identifier(name)} = ${writer.bind(value)}`;
		return [
			...Object.entries(this.key).map(([name, value]) =>
				equal(`${ROW}.${name}`, value),
			),
			equal(`${LANGUAGE}.${code}`, this.code),
			equal(`${LANGUAGE}.${isMain}`, false),
		].join(' AND ');
	}
}
