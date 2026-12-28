import type { Statement, StatementSource } from '../database/statement';
import { SqlWriter } from '../sql/sql-writer';
import type { TranslationLayout, TranslationState } from './layout';

/** How far a file is translated to a language. */
export interface TranslationProgress {
	/** The texts to translate, done or not: every one but an empty base text that has no translation. */
	readonly texts: number;
	/** Those that have none. */
	readonly missing: number;
	/** Those whose translation was made from a base text that says something else now. */
	readonly outdated: number;
}

/** Counts the `TranslationProgress` of a file in one language: every translated column of every table. */
export class ProgressCount implements StatementSource {
	constructor(
		private readonly layout: TranslationLayout,
		private readonly code: string,
	) {}

	toStatement(): Statement {
		const writer = new SqlWriter();
		const counted = (state: TranslationState) =>
			`count(*) FILTER (WHERE \`state\` = ${writer.bind(state)}) AS ${writer.identifier(state)}`;
		return writer.statement([
			`SELECT count(*) AS \`texts\`, ${counted('missing')}, ${counted('outdated')}`,
			`FROM (${this.states(writer).join(' UNION ALL ')})`,
		]);
	}

	/** One SELECT per translated column, of the state of each text of it that counts: `current` without a translation is an empty base text. */
	private states(writer: SqlWriter): string[] {
		const { tables, columns } = this.layout;
		const current: TranslationState = 'current';
		return Object.values(tables).flatMap(table =>
			Object.values(table.columns).map(({ state, text }) => {
				const held = writer.identifier(state);
				return [
					`SELECT ${held} AS \`state\` FROM ${writer.identifier(table.versions)}`,
					`WHERE ${writer.identifier(columns.language)} = ${writer.bind(this.code)}`,
					`AND (${held} <> ${writer.bind(current)} OR ${writer.identifier(text)} IS NOT NULL)`,
				].join(' ');
			}),
		);
	}
}
