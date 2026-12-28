import type { Transaction } from '../database/transaction';
import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import type { SelectBuilder } from '../sql/select';
import type { LanguageSource } from '../translate/language-source';
import { VersionLoader, type HeldVersions } from '../translate/version-loader';
import type { Decider } from './collection.svelte';
import { RowsRead } from './rows-read';

/**
 * What a query has to do with languages: the one its `builder` reads in, those named within it,
 * and those its rows are loaded in beside. Which classes and tables they mean an open file knows,
 * so they are asked for before the query runs. Immutable, as the query is.
 */
export class QueryLanguages<M extends Model> {
	constructor(
		private readonly modelClass: ModelClass<M>,
		private readonly builder: SelectBuilder,
		/** The languages to load the rows in, beside the one they are read in. */
		readonly beside: readonly string[] = [],
		/** For rows read again, whose languages were found to be there: it goes on without one removed since. */
		readonly isFollowed = false,
	) {}

	/** The same, of a query that goes on as `builder`. */
	of(builder: SelectBuilder): QueryLanguages<M> {
		return this.with({ builder });
	}

	and(languages: readonly string[]): QueryLanguages<M> {
		return this.with({
			beside: [...new Set([...this.beside, ...languages])],
		});
	}

	withoutBeside(): QueryLanguages<M> {
		return this.with({ beside: [] });
	}

	followed(): QueryLanguages<M> {
		return this.with({ isFollowed: true });
	}

	/** The class of the query's rows: the model's own, or its versions in the language they are read in. */
	get rowClass(): ModelClass<M> {
		return this.source?.classFor(this.modelClass) ?? this.modelClass;
	}

	/** Whether one is named that the file is yet to be asked for. */
	get areUnasked(): boolean {
		const { source } = this;
		return (
			!this.isFollowed &&
			((source !== null && !source.isFound) ||
				this.beside.length > 0 ||
				this.others().some(other => other.asksLanguage))
		);
	}

	/** Opens the file, and refuses a language it has not, as `tx` leaves them when given. */
	async ask(tx?: Transaction): Promise<void> {
		await this.source?.assertFound(tx);
		await VersionLoader.assertLoadable(this.rowClass, this.beside, tx);
		for (const other of this.others()) await other.assertAskable?.(tx);
	}

	/** Whether the versions the query reads went with their language, which a table that is not translated does not tell. */
	get areGone(): boolean {
		const { source } = this;
		return (
			source !== null &&
			!source.database.languages.all.includes(source.code)
		);
	}

	/** What a live value follows of the tables read beside the query's own, in the language they are read in. */
	others(): Decider[] {
		const { source } = this;
		const others = this.builder.others() as Decider[];
		return source
			? others.map(other => other.in?.(source) ?? other)
			: others;
	}

	/** The same for a query this one is within, which goes by its rows too, and their `columns`. */
	readWithin(columns: readonly string[] | null): Decider[] {
		return [
			new RowsRead(this.modelClass, columns, this.source),
			...this.others(),
		];
	}

	/** `rows`, a selection of versions, with what tells of each translation selected; distinct ones go without, which it would tell apart. */
	whole(rows: SelectBuilder): SelectBuilder {
		if (!this.source || rows.isDistinct) return rows;

		const { table } = this.rowClass;
		const told = [...this.modelClass.table.columns.keys()]
			.filter(column => rows.selects(table.qualified(column)))
			.flatMap(column => table.readWith(column))
			.map(column => `${table.name}.${column}`);
		return told.length > 0 ? rows.select(...told) : rows;
	}

	/** Loads `rows` in the languages beside. */
	load(
		rows: readonly M[],
		held: HeldVersions,
		tx?: Transaction,
	): Promise<void> {
		return new VersionLoader(this.beside, tx, held).load(
			rows,
			this.rowClass,
		);
	}

	private get source(): LanguageSource | null {
		return this.builder.language;
	}

	private with({
		builder = this.builder,
		beside = this.beside,
		isFollowed = this.isFollowed,
	}: {
		builder?: SelectBuilder;
		beside?: readonly string[];
		isFollowed?: boolean;
	}): QueryLanguages<M> {
		return new QueryLanguages(this.modelClass, builder, beside, isFollowed);
	}
}
