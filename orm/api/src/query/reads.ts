import { OrmError } from '../errors';
import type { Model } from '../model/model';
import type { ColumnKey, ModelClass, ModelRef } from '../model/types';
import type { Table } from '../schema/table';
import type { RawReads } from '../sql/conditions';
import type { Decider } from './collection.svelte';
import type { Entry } from './live';

/**
 * A model and the columns whose change decides a value, made with `Model.reading(...)`, or with
 * `Model.updating(...)`, where its rows coming and going decide nothing.
 */
export interface Reading<M extends Model = Model> {
	readonly model: ModelRef<M>;
	readonly columns: readonly ColumnKey<M>[];
	readonly updatesOnly: boolean;
}

/** One entry of `reads`: a model, every column of it, or a model with the columns that decide. */
export type Read = (abstract new () => object) | Reading<any>;

/** What a raw fragment of a query on `M` reads: its own columns by name, other models as in `reads`. */
export interface RawOptions<M extends Model> {
	reads: readonly (ColumnKey<M> | Read)[];
}

/** `reads` of a raw fragment, split into the query's own columns and the other tables. */
export function rawReads(
	options: RawOptions<any> | undefined,
): RawReads | undefined {
	if (!options) return undefined;
	const columns: string[] = [];
	const others: Read[] = [];
	for (const read of options.reads) {
		if (typeof read === 'string') columns.push(read);
		else others.push(read);
	}
	return { columns, others: decidersOf(others) };
}

/** `model` with `columns`, checked against its own; a model over a view is refused. */
export function readingOf<M extends Model>(
	model: ModelRef<M>,
	columns: readonly ColumnKey<M>[],
	updatesOnly: boolean,
): Reading<M> {
	const { table } = model;
	if (table.isView) {
		throw new OrmError(
			`[orm] ${model.name} is read from a view, which stands for what its own reads ` +
				'names. Name it alone, or name the columns of those tables there.',
		);
	}
	for (const column of columns) {
		if (!table.has(column)) {
			throw new OrmError(
				`[orm] ${model.name} declares no column named '${column}'.`,
			);
		}
	}
	return { model, columns, updatesOnly };
}

const expanded = new WeakMap<object, readonly Decider[]>();

/**
 * Whether `entry` concerns one of `deciders`: a row of its model came or went, where that counts,
 * or a column it names changed.
 */
export function decides(deciders: readonly Decider[], entry: Entry): boolean {
	return deciders.some(({ modelClass, columns, updatesOnly }) => {
		if (entry.model.constructor !== modelClass) return false;
		if (entry.kind !== 'updated') return !updatesOnly;
		return (
			columns === null ||
			Object.keys(entry.changes).some(held =>
				isAmong(columns, held, modelClass.table),
			)
		);
	});
}

/** Whether what a model of `table` holds in `held` is shown in one of `columns`, each bare or with the table's name. */
export function isAmong(
	columns: readonly string[],
	held: string,
	table: Table,
): boolean {
	const column = table.shownIn(held);
	return (
		columns.includes(column) || columns.includes(`${table.name}.${column}`)
	);
}

/**
 * The tables, and their columns, whose writes concern what `reads` names. A model over a view
 * stands for what its own `reads` names; one reached again on the way is skipped.
 */
export function decidersOf(
	reads: readonly Read[],
	passing: ReadonlySet<object> = new Set(),
): Decider[] {
	return reads.flatMap((read): Decider[] => {
		if (typeof read !== 'function') {
			return [
				{
					modelClass: read.model as ModelClass<any>,
					columns: read.columns,
					updatesOnly: read.updatesOnly,
				},
			];
		}
		const { table } = read as { table?: Table };
		if (!table?.isView) {
			return [{ modelClass: read as ModelClass<any>, columns: null }];
		}
		if (passing.has(read)) return [];
		return [...viewDeciders(read, passing)];
	});
}

/** What a model over a view stands for, from its own `reads`. */
export function viewDeciders(
	viewClass: object,
	passing: ReadonlySet<object> = new Set(),
): readonly Decider[] {
	const known = expanded.get(viewClass);
	if (known) return known;
	const { table } = viewClass as { table: Table };
	const found = decidersOf(table.reads, new Set([...passing, viewClass]));
	if (passing.size === 0) expanded.set(viewClass, found);
	return found;
}
