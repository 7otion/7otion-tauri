import type { Statement, StatementSource } from '../database/statement';
import type { Values } from '../sql/insert';
import { SqlWriter } from '../sql/sql-writer';
import {
	translatedTable,
	type TranslatedPlace,
	type TranslationLayout,
	type TranslationStatus,
} from './layout';

/** The names of the row and of its versions, in the statement. */
const ROW = 'row';
const VERSION = 'version';

/**
 * Says of the translations of one column of a row that they were made from the base text the row
 * has as it runs. It writes nothing for one that was already.
 */
export class TextConfirm implements StatementSource {
	constructor(
		private readonly layout: TranslationLayout,
		private readonly place: TranslatedPlace,
		/** The row's, encoded. */
		private readonly key: Values,
		/** The one language, where a missing translation becomes the words of the base text; null for all, where it stays missing. */
		private readonly code: string | null,
	) {}

	toStatement(): Statement {
		const { language, text, from } = this.layout.columns;
		const { table, column, names } = this.place;
		const { versions } = translatedTable(this.layout, table)!;
		const writer = new SqlWriter();
		const keys = Object.keys(this.key);
		const made = writer.identifier(from);
		const selected = [
			...[...keys, language, column].map(name => `${VERSION}.${name}`),
			`${ROW}.${column}`,
		];
		const joined = keys.map(
			name =>
				`${writer.identifier(`${ROW}.${name}`)} = ${writer.identifier(`${VERSION}.${name}`)}`,
		);

		return writer.statement([
			`INSERT INTO ${writer.identifier(names.texts)}`,
			`(${writer.identifiers([...keys, language, text, from])})`,
			`SELECT ${writer.identifiers(selected)}`,
			`FROM ${writer.identifier(versions)} AS ${writer.identifier(VERSION)}`,
			`JOIN ${writer.identifier(table)} AS ${writer.identifier(ROW)}`,
			`ON ${joined.join(' AND ')}`,
			`WHERE ${this.found(writer)}`,
			`ON CONFLICT (${writer.identifiers([...keys, language])}) DO UPDATE SET`,
			`${made} = excluded.${made}`,
		]);
	}

	private found(writer: SqlWriter): string {
		const { language } = this.layout.columns;
		const statuses: TranslationStatus[] =
			this.code === null ? ['outdated'] : ['outdated', 'missing'];
		const located =
			this.code === null
				? this.key
				: { ...this.key, [language]: this.code };
		const equal = Object.entries(located).map(
			([name, value]) =>
				`${writer.identifier(`${VERSION}.${name}`)} = ${writer.bind(value)}`,
		);
		const status = writer.identifier(
			`${VERSION}.${this.place.names.status}`,
		);
		return [...equal, `${status} IN ${writer.list(statuses)}`].join(
			' AND ',
		);
	}
}
