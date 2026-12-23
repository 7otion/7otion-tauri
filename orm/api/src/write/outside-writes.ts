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

/** A row written elsewhere, by the key it has in one model's terms. */
interface Arrival {
	written: WireWritten;
	/** The key as the model holds it, in its key columns' order. */
	key: unknown[];
	signature: string;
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
					const found = await this.entriesOf(modelClass, written);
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
		const failures: AfterCommitFailure[] = [];
		for (const { model, kind, changes } of entries) {
			if (kind === 'deleted') continue;
			try {
				await model.$relations.followKeys(Object.keys(changes));
			} catch (error) {
				failures.push({ source: 'loaded relations', error });
			}
		}
		// Numbered before every read, so a count asks again: it may hold these rows already.
		for (const error of await this.registry.reconcile(entries, 0)) {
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

	private async entriesOf(
		modelClass: ModelClass<any>,
		written: readonly WireWritten[],
	): Promise<Entry[]> {
		const arrivals = written.flatMap(row =>
			OutsideWrites.arrival(modelClass, row),
		);
		const began = Clock.now();
		const fresh = await this.read(
			modelClass,
			arrivals.filter(({ written }) => written.kind !== 'deleted'),
		);

		const entries: Entry[] = [];
		for (const arrival of arrivals) {
			if (arrival.written.kind === 'deleted') {
				entries.push(this.gone(modelClass, arrival));
				continue;
			}
			const row = fresh.get(arrival.signature);
			// Deleted since, which a later notice tells.
			if (row) entries.push(this.come(modelClass, arrival, row, began));
		}
		return entries;
	}

	/** None for a model whose key columns are not the table's. */
	private static arrival(
		{ table }: ModelClass<any>,
		written: WireWritten,
	): Arrival[] {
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
		return [{ written, key, signature }];
	}

	private async read(
		modelClass: ModelClass<any>,
		arrivals: readonly Arrival[],
	): Promise<Map<string | null, Row>> {
		const { table } = modelClass;
		const { columns } = table.primaryKey;
		const rows = new Map<string | null, Row>();
		for (const chunk of Chunks.of(
			arrivals.map(({ key }) => key),
			columns.length,
		)) {
			const found = await modelClass
				.query()
				.whereAnyOf(columns, chunk)
				.rows();
			for (const row of found) {
				rows.set(
					table.storedSignature(
						columns,
						columns.map(column => row[column]),
					),
					row,
				);
			}
		}
		return rows;
	}

	/** The row as it is now, on the instance held for it, or on the one held when it was deleted. */
	private come(
		modelClass: ModelClass<any>,
		{ written, signature }: Arrival,
		row: Row,
		began: number,
	): Entry {
		const known =
			this.map.get(modelClass, signature) ??
			this.map.revive(modelClass, signature);
		// One from before the last `Model.connect()` gives way to this read.
		const held =
			known?.$generation === modelClass.$generation ? known : undefined;
		const wasThere = held?.$exists === true;
		const before = wasThere ? { ...held.$attributes.all() } : {};
		const model: Model = new Hydrator(
			modelClass,
			modelClass.$generation,
			undefined,
			began,
		).hydrate(row);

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
		};
	}

	/**
	 * The columns said to have changed, and any that did; every one when neither is known, as for
	 * a row this page did not hold.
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
			(changed.length > 0 ? changed : names).map(name => [
				name,
				{ from: before[name], to: now[name] },
			]),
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
