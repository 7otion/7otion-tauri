import type { Transaction } from '../database/transaction';
import type { ModelClass } from '../model/types';
import type { Decider } from '../query/collection.svelte';
import type { Subquery } from '../sql/conditions';
import type { SqlWriter } from '../sql/sql-writer';
import {
	requireTranslated,
	requireTranslatedTable,
	type TranslationLayout,
	type TranslationStatus,
} from './layout';
import { VersionClasses } from './version-classes';

/**
 * Whether a row's translation in a language is in a status, as a query has it: what it looks for,
 * and what a live value follows for it, the row's version in that language. Both take names an
 * open file gives, so they are asked for once a query runs.
 */
export class StatusCondition implements Subquery, Decider {
	/** A version comes and goes with its row, which the query follows itself. */
	readonly updatesOnly = true;
	readonly asksLanguage = true;
	private versions: ModelClass<any> | null = null;

	constructor(
		private readonly model: ModelClass<any>,
		private readonly language: string,
		private readonly status: TranslationStatus,
		/** Null for any translated one. */
		private readonly column: string | null,
	) {}

	/** Opens the file, and refuses what it does not translate, as `tx` leaves its languages when given. */
	async assertAskable(tx?: Transaction): Promise<void> {
		const { languages } = this.model.database;
		await languages.$assertTranslated(this.language, tx);
		this.translated(languages.$requireLayout());
	}

	get modelClass(): ModelClass<any> {
		return (this.versions ??= VersionClasses.of(
			this.model.database,
		).classFor(this.model, this.language));
	}

	/** A change of the base text is told by its column alone, whatever that did to the status. */
	get columns(): readonly string[] {
		const { layout } = this.modelClass.$language!;
		return this.translated(layout).flatMap(({ name, status }) => [
			name,
			status,
		]);
	}

	/** The version of the query's row, where it is in that status. */
	write(writer: SqlWriter): string {
		const { model } = this;
		const layout = model.database.languages.$requireLayout();
		const { versions } = requireTranslatedTable(layout, model);
		const own = (name: string) => writer.identifier(`${versions}.${name}`);
		const joined = model.table.primaryKey.columns.map(
			name =>
				`${own(name)} = ${writer.identifier(`${model.table.name}.${name}`)}`,
		);
		const statuses = this.translated(layout).map(({ status }) =>
			own(status),
		);
		return [
			`SELECT 1 FROM ${writer.identifier(versions)}`,
			`WHERE ${joined.join(' AND ')}`,
			`AND ${own(layout.columns.language)} = ${writer.bind(this.language)}`,
			`AND ${writer.bind(this.status)} IN (${statuses.join(', ')})`,
		].join(' ');
	}

	/** The columns it is about, each with the view's column of its status. */
	private translated(
		layout: TranslationLayout,
	): { name: string; status: string }[] {
		const { model, column } = this;
		const names =
			column === null
				? Object.keys(requireTranslatedTable(layout, model).columns)
				: [column];
		return names.map(name => ({
			name,
			status: requireTranslated(layout, model, name).status,
		}));
	}
}
