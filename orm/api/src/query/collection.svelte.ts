import type { Pause } from '../reactivity/pause.svelte';
import { Signal } from '../reactivity/signal.svelte';
import type { Model } from '../model/model';
import type { Transaction } from '../database/transaction';
import type { ModelClass } from '../model/types';
import type { LanguageSource } from '../translate/language-source';
import { LiveRegistry, type Entry, type Live } from './live';
import { decides, isAmong } from './reads';

/** A read-only list of rows. `rows` is replaced whole on every change and never edited. */
export class Collection<T> implements Iterable<T> {
	private held: readonly T[];
	private readonly signal = new Signal();

	/** @internal */
	constructor(rows: readonly T[]) {
		this.held = rows;
	}

	/** Every read goes through here, so one dependency covers them all. */
	get rows(): readonly T[] {
		this.signal.read();
		return this.held;
	}

	[Symbol.iterator](): Iterator<T> {
		return this.rows[Symbol.iterator]();
	}

	get length(): number {
		return this.rows.length;
	}

	at(index: number): T | undefined {
		return this.rows.at(index);
	}

	get first(): T | undefined {
		return this.rows[0];
	}

	get last(): T | undefined {
		return this.rows.at(-1);
	}

	find(predicate: (row: T, index: number) => boolean): T | undefined {
		return this.rows.find(predicate);
	}

	some(predicate: (row: T, index: number) => boolean): boolean {
		return this.rows.some(predicate);
	}

	every(predicate: (row: T, index: number) => boolean): boolean {
		return this.rows.every(predicate);
	}

	includes(row: T): boolean {
		return this.rows.includes(row);
	}

	reduce<A>(reducer: (total: A, row: T, index: number) => A, start: A): A {
		return this.rows.reduce(reducer, start);
	}

	forEach(callback: (row: T, index: number) => void): void {
		this.rows.forEach(callback);
	}

	/** What `fn` makes of each row, as a plain array of this moment. */
	map<U>(fn: (row: T, index: number) => U): U[] {
		return this.rows.map(fn);
	}

	/** The rows `predicate` keeps, as a plain array of this moment. */
	filter(predicate: (row: T, index: number) => boolean): T[] {
		return this.rows.filter(predicate);
	}

	/** Sorted by a column, or by what `by` gives for each row, nulls first ascending as SQLite orders them; a plain array. */
	sortBy(
		by: keyof T | ((row: T) => unknown),
		direction: 'asc' | 'desc' = 'asc',
	): T[] {
		const value = typeof by === 'function' ? by : (row: T) => row[by];
		const sign = direction === 'desc' ? -1 : 1;
		return [...this.rows].sort((a, b) => {
			const [x, y] = [value(a), value(b)] as [any, any];
			if (x === y || (x == null && y == null)) return 0;
			if (x == null) return -sign;
			if (y == null) return sign;
			return x < y ? -sign : x > y ? sign : 0;
		});
	}

	pluck<K extends keyof T>(key: K): T[K][] {
		return this.rows.map(row => row[key]);
	}

	keyBy<K extends keyof T>(key: K): Map<T[K], T> {
		return new Map(this.rows.map(row => [row[key], row]));
	}

	groupBy<K extends keyof T>(key: K): Map<T[K], T[]> {
		const groups = new Map<T[K], T[]>();
		for (const row of this.rows) {
			const group = groups.get(row[key]);
			if (group) group.push(row);
			else groups.set(row[key], [row]);
		}
		return groups;
	}

	/** A plain copy, which no longer follows the database. */
	toArray(): T[] {
		return [...this.rows];
	}

	toJSON(): readonly T[] {
		return this.rows;
	}

	/** Stops keeping this list correct. The rows stay as they are. A plain list follows nothing to stop. */
	release(): void {}

	/** @internal */
	replace(rows: readonly T[]): void {
		this.held = rows;
		this.signal.bump();
	}

	/** @internal The models a loaded relation's value holds: a collection's rows, or the one model. */
	static modelsIn(value: unknown): Model[] {
		const list = value instanceof Collection ? value.rows : [value];
		return list.filter(
			(related): related is Model =>
				related !== null && related !== undefined,
		);
	}

	/** @internal Same rows in the same order. */
	static same(a: readonly unknown[], b: readonly unknown[]): boolean {
		return (
			a.length === b.length && a.every((row, index) => row === b[index])
		);
	}
}

export interface Decider {
	modelClass: ModelClass<any>;
	columns: readonly string[] | null;
	/** Whether its rows coming and going decide nothing. */
	updatesOnly?: boolean;
	/** Whether it names a language the file is yet to be asked for, with `assertAskable`. */
	readonly asksLanguage?: boolean;
	assertAskable?(tx?: Transaction): Promise<void>;
	/** The same in `language`; itself where it names one. Left out by what reads its table as it is. */
	in?(language: LanguageSource): Decider;
}

export interface Decided {
	modelClass: ModelClass<any>;
	decidingColumns: readonly string[] | null;
	also?: readonly Decider[];
}

/** How a live value asks for its rows again, and which columns of them decide it. */
export interface Source<M extends Model> extends Decided {
	modelClass: ModelClass<M>;
	fetch(): Promise<readonly M[]>;
	/** Columns of the model's table; null when any change may matter. */
	decidingColumns: readonly string[] | null;
	/** Any delete may matter: under a limit or offset a row that leaves may let another in, and a row read without its key is a copy the delete does not name. */
	bounded: boolean;
	/** Under an offset: a row before the first that stops matching moves every row up. */
	shifts?: boolean;
	/** At most one row can match, found by its primary key. */
	unique?: boolean;
	/** Whether `row` is one this source would fetch; undefined when only a query can tell. */
	matches?(row: M): boolean | undefined;
	/** Loads beneath rows that joined what the value was loaded with beneath it. */
	complete?(rows: readonly M[]): Promise<void>;
	judge?: Judge<M>;
	/** `LiveRegistry.version` of the model when the rows were read; left out when read in a turn. */
	seen?: number;
	follow?(
		live: Live & { readonly rows: readonly M[] },
		seen: number | undefined,
	): () => void;
	/** Whether what holds the value can still show it; left out, it can until the value is released. */
	isHeld?(): boolean;
}

export interface Judge<M extends Model> {
	matches(row: M): boolean | undefined;
	/** Whether `row` was read with every column the query reads. */
	isWhole(row: M): boolean;
	readonly ordered: boolean;
	order(a: M, b: M): number | undefined;
	load(rows: readonly M[]): Promise<void>;
}

/** Whether a change to what is held in `held` may change what `source` fetches. */
export function decidedBy(
	source: Pick<Source<any>, 'modelClass' | 'decidingColumns'>,
	held: string,
): boolean {
	const { decidingColumns, modelClass } = source;
	return (
		decidingColumns === null ||
		isAmong(decidingColumns, held, modelClass.table)
	);
}

export function decidedElsewhere(source: Decided, entry: Entry): boolean {
	return decides(source.also ?? [], entry);
}

export function follows(source: Decided): object[] {
	return [
		...new Set(
			(source.also ?? [])
				.map(({ modelClass }) => modelClass)
				.filter(modelClass => modelClass !== source.modelClass),
		),
	];
}

/**
 * A collection that stays correct: a row that starts to match its query joins, one that stops
 * matching leaves, and its order follows the query. Put right after each commit.
 */
export class LiveCollection<M extends Model>
	extends Collection<M>
	implements Live
{
	/** @internal */
	pause: Pause | null = null;
	private isReleased = false;
	private leave: (() => void) | undefined;

	constructor(
		private source: Source<M>,
		rows: readonly M[],
	) {
		super(rows);
		if (source.follow) {
			this.leave = source.follow(this, source.seen);
			return;
		}
		const registry = LiveRegistry.of(source.modelClass.database);
		registry.follow(
			this,
			source.seen ?? registry.version(source.modelClass),
		);
		for (const modelClass of follows(source))
			registry.add(this, modelClass);
	}

	get modelClass(): ModelClass<M> {
		return this.source.modelClass;
	}

	/** @internal */
	get released(): boolean {
		return this.isReleased || this.source.isHeld?.() === false;
	}

	override release(): void {
		this.isReleased = true;
		this.leave?.();
	}

	/** @internal Goes on as the list of `rows`, read again through `source`, for whoever holds it. */
	renew(source: Source<M>, rows: readonly M[]): void {
		this.leave?.();
		this.source = source;
		if (!Collection.same(rows, this.rows)) this.replace(rows);
		this.leave = source.follow?.(this, source.seen);
	}

	/**
	 * @internal A deleted row leaves at once. A created row, a deciding column changed, or under a
	 * limit any delete, asks again; another change to a member leaves the list as it is.
	 */
	async reconcile(entries: readonly Entry[]): Promise<void> {
		if (this.released) return;

		const { source } = this;
		const { judge, bounded, shifts } = source;
		let ask = false;
		let rows = this.rows;
		const deleted = new Set<Model>();
		const touched = new Set<M>();
		for (const entry of entries) {
			if (decidedElsewhere(source, entry)) ask = true;
			if (entry.model.constructor !== source.modelClass) continue;
			const row = entry.model as M;
			if (entry.kind === 'deleted') {
				deleted.add(row);
				// A second instance of a row still there gives its place to the row's own.
				if (row.$exists && rows.includes(row)) ask = true;
				if (
					bounded &&
					(!judge ||
						rows.includes(row) ||
						judge.matches(row) !== false)
				) {
					ask = true;
				}
				continue;
			}
			if (
				entry.kind === 'created' ||
				Object.keys(entry.changes).some(column =>
					decidedBy(source, column),
				)
			) {
				if (judge && !(shifts && entry.kind === 'updated'))
					touched.add(row);
				else ask = true;
			}
		}
		if (deleted.size) {
			const kept = rows.filter(row => !deleted.has(row));
			if (kept.length !== rows.length) rows = kept;
		}

		// A row created and deleted in the same commit is no candidate.
		for (const row of deleted) {
			if (!row.$exists) touched.delete(row as M);
		}

		let joined: readonly M[] = [];
		if (!ask && judge && touched.size > 0) {
			const judged = LiveCollection.judged(judge, rows, touched, bounded);
			// A row that joins has its relations asked for, which waits too while paused.
			if (
				judged === undefined ||
				(judged.joined.length > 0 && this.pause?.holds())
			) {
				ask = true;
			} else {
				rows = judged.rows;
				joined = judged.joined;
			}
		}

		if (!ask && joined.length > 0) {
			await judge!.load(joined);
			if (this.released || this.source !== source) return;
		}

		if (ask && !this.pause?.holds()) {
			const fetched = await source.fetch();
			await source.complete?.(fetched);
			if (this.released || this.source !== source) return;
			rows = Collection.same(fetched, this.rows) ? this.rows : fetched;
		}
		if (rows !== this.rows) this.replace(rows);
	}

	private static judged<M extends Model>(
		judge: Judge<M>,
		held: readonly M[],
		touched: ReadonlySet<M>,
		bounded: boolean,
	): { rows: readonly M[]; joined: readonly M[] } | undefined {
		let rows = held;
		const placing: M[] = [];
		const joined: M[] = [];
		for (const row of touched) {
			// Deleted since, by a write that may yet roll back.
			if (!row.$exists) return undefined;
			const matches = judge.matches(row);
			if (matches === undefined) return undefined;
			const at = rows.indexOf(row);
			if (bounded) {
				if (matches || at !== -1) return undefined;
				continue;
			}
			if (!matches) {
				if (at !== -1) rows = rows.filter(other => other !== row);
				continue;
			}
			if (at === -1) {
				if (!judge.isWhole(row)) return undefined;
				placing.push(row);
				joined.push(row);
				continue;
			}
			const inPlace = LiveCollection.inPlace(judge, rows, at, touched);
			if (inPlace === undefined) return undefined;
			if (!inPlace) {
				rows = rows.filter(other => other !== row);
				placing.push(row);
			}
		}

		for (const row of placing) {
			const placed = LiveCollection.place(judge, rows, row);
			if (placed === undefined) return undefined;
			rows = placed;
		}
		if (judge.ordered) {
			for (let at = 1; at < rows.length; at++) {
				const order = judge.order(rows[at - 1]!, rows[at]!);
				if (order === undefined || order > 0) return undefined;
			}
		}
		return { rows, joined };
	}

	private static inPlace<M extends Model>(
		judge: Judge<M>,
		rows: readonly M[],
		at: number,
		touched: ReadonlySet<M>,
	): boolean | undefined {
		if (!judge.ordered) return true;
		const row = rows[at]!;
		let before = at - 1;
		while (before >= 0 && touched.has(rows[before]!)) before--;
		let after = at + 1;
		while (after < rows.length && touched.has(rows[after]!)) after++;
		const above = before >= 0 ? judge.order(rows[before]!, row) : -1;
		const below = after < rows.length ? judge.order(row, rows[after]!) : -1;
		if (above === undefined || below === undefined) return undefined;
		return above <= 0 && below <= 0;
	}

	private static place<M extends Model>(
		judge: Judge<M>,
		rows: readonly M[],
		row: M,
	): readonly M[] | undefined {
		if (!judge.ordered) return [...rows, row];
		let at = rows.length;
		for (let index = 0; index < rows.length; index++) {
			const order = judge.order(row, rows[index]!);
			if (order === undefined) return undefined;
			if (order < 0) {
				at = index;
				break;
			}
		}
		return [...rows.slice(0, at), row, ...rows.slice(at)];
	}

	/** @internal */
	async refetch(): Promise<void> {
		if (this.released || this.pause?.holds()) return;
		const { source } = this;
		const fetched = await source.fetch();
		await source.complete?.(fetched);
		if (this.released || this.source !== source) return;
		if (!Collection.same(fetched, this.rows)) this.replace(fetched);
	}
}
