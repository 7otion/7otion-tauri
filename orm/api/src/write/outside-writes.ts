import { tick } from 'svelte';

import { Clock } from '../database/clock';
import type { Database } from '../database/database';
import { decodeWire, type WireWritten } from '../history/wire';
import type { MovedRow } from '../history/types';
import type { AfterCommitFailure } from '../errors';
import { IdentityMap } from '../model/identity-map';
import { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import { Hydrator } from '../query/hydrator';
import { LiveRegistry, type Entry } from '../query/live';
import { Notices } from '../reactivity/notices';
import { DeleteRules } from '../relations/delete-rules';
import { Chunks } from '../sql/chunks';
import type { Row } from '../database/statement';
import { SecondInstances } from './second-instances';
import { Settlement } from './settlement';

/** A row written elsewhere, by the key it has in one model's terms. */
interface Arrival {
	written: WireWritten;
	/** The key as the model holds it, in its key columns' order. */
	key: unknown[];
	signature: string;
	/** Shows the row once more. */
	again(): Promise<AfterCommitFailure[]>;
}

/**
 * Makes the models show rows no write of theirs told of: what going through the history changed,
 * and what Rust wrote. Each row is read again, and the live values follow it as they do any commit.
 */
export class OutsideWrites {
	private readonly map: IdentityMap;
	private readonly registry: LiveRegistry;

	constructor(private readonly database: Database) {
		this.map = IdentityMap.of(database);
		this.registry = LiveRegistry.of(database);
	}

	/**
	 * Runs in a turn, after every earlier commit; `stand` is told with it. Unless `isAsked`, a
	 * table nothing on the page follows is not read. The rows by the first model of each table.
	 */
	async show(
		rows: readonly WireWritten[],
		stand: () => void,
		isAsked: boolean,
	): Promise<{ moved: MovedRow[]; failures: AfterCommitFailure[] }> {
		const shown = await this.registry.turn(async () => {
			Notices.hold();
			try {
				stand();
				return await this.settle(rows, isAsked);
			} finally {
				Notices.release();
			}
		});
		// What reads the models has run again before the caller goes on.
		await tick();
		return shown;
	}

	private async settle(
		rows: readonly WireWritten[],
		isAsked: boolean,
	): Promise<{ moved: MovedRow[]; failures: AfterCommitFailure[] }> {
		const moved: MovedRow[] = [];
		const entries: Entry[] = [];
		const failures: AfterCommitFailure[] = [];
		// The models read another database by now, whose rows these are not.
		if (Model.$default !== this.database) return { moved, failures: [] };
		for (const [table, written] of OutsideWrites.byTable(rows)) {
			for (const [index, modelClass] of this.classesOver(
				table,
			).entries()) {
				const isFirst = index === 0;
				if (!this.isFollowed(modelClass) && !(isAsked && isFirst))
					continue;
				try {
					const arrivals = written.flatMap(row =>
						this.arrival(modelClass, row),
					);
					// Before the row is read, and after: a write may begin meanwhile.
					for (const arrival of arrivals)
						this.showAfterWrites(modelClass, arrival);
					const found = await this.entriesOf(modelClass, arrivals);
					for (const arrival of arrivals)
						this.showAfterWrites(modelClass, arrival);
					entries.push(...found);
					if (isFirst)
						moved.push(
							...found.map(({ kind, model }) => ({
								kind,
								model,
							})),
						);
				} catch (error) {
					// As a row the model refuses: the write stands, whatever one table's rows do.
					failures.push({ source: modelClass.name, error });
				}
			}
		}
		failures.push(...(await this.follow(entries)));
		return { moved, failures };
	}

	/** What reads the rows' models, and the live values their classes decide, are put right. */
	private async follow(
		entries: readonly Entry[],
	): Promise<AfterCommitFailure[]> {
		const seconds = new SecondInstances();
		for (const entry of entries) {
			if (entry.replaced)
				seconds.unite(entry, entry.model, entry.replaced);
		}
		const failures = await seconds.loadRelations();
		for (const { model, kind, changes } of entries) {
			if (kind === 'deleted') continue;
			try {
				await model.$relations.followKeys(Object.keys(changes));
			} catch (error) {
				failures.push({ source: 'loaded relations', error });
			}
		}
		// Numbered before every read, so a count asks again: it may hold these rows already.
		for (const error of await this.registry.reconcile(
			[...entries, ...seconds.strays],
			0,
		)) {
			failures.push({ source: 'collections', error });
		}
		return failures;
	}

	private static byTable(
		rows: readonly WireWritten[],
	): Map<string, WireWritten[]> {
		const byTable = new Map<string, WireWritten[]>();
		for (const row of rows) {
			const same = byTable.get(row.table);
			if (same) same.push(row);
			else byTable.set(row.table, [row]);
		}
		return byTable;
	}

	/** The models of `table`: those that define it, then their subclasses in use. */
	private classesOver(table: string): ModelClass<any>[] {
		const defined = DeleteRules.classesOver(table);
		const tables = new Set<object>(
			defined.map(modelClass => modelClass.table),
		);
		const used = [...this.map.classes(), ...this.registry.classes()].filter(
			modelClass => tables.has((modelClass as ModelClass).table),
		) as ModelClass<any>[];
		return [...new Set([...defined, ...used])];
	}

	private isFollowed(modelClass: ModelClass<any>): boolean {
		return this.map.holds(modelClass) || this.registry.follows(modelClass);
	}

	/** The entries of rows written elsewhere. One that a write of the page has passed on since is left to that write to tell. */
	private entriesOf(
		modelClass: ModelClass<any>,
		arrivals: readonly Arrival[],
	): Promise<Entry[]> {
		return this.read(modelClass, arrivals, (hydrator, fresh) => {
			const entries: Entry[] = [];
			for (const arrival of arrivals) {
				const { written, signature } = arrival;
				if (
					this.map.isPassedSince(
						modelClass,
						signature,
						hydrator.began,
					)
				)
					continue;
				const row = fresh.get(signature);
				if (row) {
					entries.push(this.come(modelClass, arrival, row, hydrator));
				} else if (written.kind === 'deleted') {
					entries.push(this.gone(modelClass, arrival));
				}
				// Else deleted since, which a later notice tells.
			}
			return entries;
		});
	}

	/**
	 * Has the row shown again once each write of the page under way that has it too is over: only
	 * the row says then which came last, and whether the page's stood.
	 */
	private showAfterWrites(
		modelClass: ModelClass<any>,
		{ signature, again }: Arrival,
	): void {
		Settlement.after(this.database, modelClass.table, signature, again);
	}

	/** `arrival` once more, under the key its row has by now. */
	private async showAgain(
		modelClass: ModelClass<any>,
		arrival: Arrival,
		model: Model | undefined,
	): Promise<AfterCommitFailure[]> {
		const signature = model?.$exists
			? model.$attributes.persistedKeySignature()
			: null;
		const now =
			signature === null || signature === arrival.signature
				? arrival
				: {
						...arrival,
						key: model!.$attributes.persistedKey(),
						signature,
					};
		try {
			return await this.follow(await this.entriesOf(modelClass, [now]));
		} catch (error) {
			return [{ source: modelClass.name, error }];
		}
	}

	/** None for a model whose key columns are not the table's. */
	private arrival(
		modelClass: ModelClass<any>,
		written: WireWritten,
	): Arrival[] {
		const { table } = modelClass;
		const { columns } = table.primaryKey;
		const stored = columns.map(column => {
			const value = written.key[column];
			return value === undefined ? undefined : decodeWire(value);
		});
		const signature = table.storedSignature(columns, stored);
		if (signature === null) return [];
		const key = columns.map((column, index) =>
			table.column(column).decode(stored[index]),
		);
		const held = this.map.get(modelClass, signature);
		const arrival: Arrival = {
			written,
			key,
			signature,
			again: () => this.showAgain(modelClass, arrival, held),
		};
		return [arrival];
	}

	/** What `take` makes of the rows as they are now, by key. A deleted one nobody holds is not asked for. */
	private async read<T>(
		modelClass: ModelClass<any>,
		arrivals: readonly Arrival[],
		take: (hydrator: Hydrator<Model>, fresh: Map<string, Row>) => T,
	): Promise<T> {
		const { table } = modelClass;
		const { columns } = table.primaryKey;
		const asked = arrivals.filter(
			({ written, signature }) =>
				written.kind !== 'deleted' ||
				this.map.get(modelClass, signature) !== undefined,
		);
		const hydrator = new Hydrator<Model>(
			modelClass,
			modelClass.$generation,
			undefined,
		);
		try {
			const fresh = new Map<string, Row>();
			for (const chunk of Chunks.of(
				asked.map(({ key }) => key),
				columns.length,
			)) {
				const found = await modelClass
					.query()
					.whereAnyOf(columns, chunk)
					.rows();
				for (const row of found) {
					const signature = table.storedSignature(
						columns,
						columns.map(column => row[column]),
					);
					if (signature !== null) fresh.set(signature, row);
				}
			}
			return take(hydrator, fresh);
		} finally {
			hydrator.over();
		}
	}

	/** The row as it is now, on the instance held for it, or on the one held when it was deleted. */
	private come(
		modelClass: ModelClass<any>,
		{ written, signature }: Arrival,
		row: Row,
		hydrator: Hydrator<Model>,
	): Entry {
		const holder = this.map.get(modelClass, signature);
		// A row that came back is the object it was, whoever read it before this.
		const back =
			holder && written.kind !== 'created'
				? undefined
				: this.map.revive(modelClass, signature);
		const known = back ?? holder;
		// One from before the last `Model.connect()` gives way to this read.
		const held =
			known?.$generation === modelClass.$generation ? known : undefined;
		const wasThere = held?.$exists === true;
		const before = wasThere ? { ...held.$attributes.all() } : {};
		const values = modelClass.table.decode(row);
		held?.$refreshed(values, { began: hydrator.began, isTold: true });
		// Held under the key it has by now: one that came back may have had another last.
		const replaced = held && this.map.register(held);
		const model = held ?? hydrator.modelOf(row);

		const kind =
			written.kind === 'created' || (held && !wasThere)
				? 'created'
				: 'updated';
		return {
			model,
			kind,
			changes: OutsideWrites.changes(
				model,
				before,
				kind === 'updated' ? written.columns : [],
			),
			key: signature,
			at: Clock.now(),
			replaced,
		};
	}

	/**
	 * The columns said to have changed, and any that did; every one when neither is known, as for
	 * a row this page did not hold. What one said to have changed was before is not known where a
	 * read has shown the change already.
	 */
	private static changes(
		model: Model,
		before: Readonly<Record<string, unknown>>,
		said: readonly string[],
	): Entry['changes'] {
		const { table } = model.constructor as ModelClass;
		const now = model.$attributes.all();
		const names = [...table.columns.keys()].filter(name => name in now);
		const changed = names.filter(
			name =>
				said.includes(name) ||
				!(name in before) ||
				!table.column(name).storesAs(now[name], before[name]),
		);
		return Object.fromEntries(
			(changed.length > 0 ? changed : names).map(name => {
				const isShown = table
					.column(name)
					.storesAs(now[name], before[name]);
				return [
					name,
					{ from: isShown ? undefined : before[name], to: now[name] },
				];
			}),
		);
	}

	/** A row nobody held is told of by a detached instance that has its key alone. */
	private gone(
		modelClass: ModelClass<any>,
		{ key, signature }: Arrival,
	): Entry {
		let model: Model | undefined = this.map.get(modelClass, signature);
		if (model) {
			this.map.retire(model);
			model.$signals.gone(modelClass.table.columns.keys());
		} else {
			this.map.gone(modelClass, signature);
			model = new modelClass() as Model;
			model.$attributes.accept(
				Object.fromEntries(
					modelClass.table.primaryKey.columns.map((column, index) => [
						column,
						key[index],
					]),
				),
			);
		}
		return {
			model,
			kind: 'deleted',
			changes: {},
			key: signature,
			at: Clock.now(),
		};
	}
}
