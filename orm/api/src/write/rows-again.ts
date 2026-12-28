import { Clock } from '../database/clock';
import type { Database } from '../database/database';
import type { Row } from '../database/statement';
import type { AfterCommitFailure } from '../errors';
import { decodeWire, type WireWritten } from '../history/wire';
import { IdentityMap } from '../model/identity-map';
import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import { Hydrator } from '../query/hydrator';
import { LiveRegistry, type Entry, type WriteKind } from '../query/live';
import { rowsByKey } from '../query/rows-by-key';
import { SecondInstances } from './second-instances';
import { Settlement } from './settlement';

/** A row that no write through its class changed, by the key it has in that class's terms. */
export interface Arrival {
	kind: WriteKind;
	/** The columns an update changed; none when it is not known which. */
	columns: readonly string[];
	/** The key as the model holds it, in its key columns' order. */
	key: readonly unknown[];
	signature: string;
	/** The row's instance, whatever key it was held under; left out, it is found by the key. */
	model?: Model;
}

/**
 * Shows rows changed past the instances of their class: each is read again by its key, its
 * instance and the live values follow it as they do any commit. Runs in a turn.
 */
export class RowsAgain {
	private readonly map: IdentityMap;
	private readonly registry: LiveRegistry;

	constructor(private readonly database: Database) {
		this.map = IdentityMap.of(database);
		this.registry = LiveRegistry.of(database);
	}

	/** `written` as `modelClass` holds it; undefined where its key columns are not the table's. */
	static arrival(
		modelClass: ModelClass<any>,
		{ kind, columns, key }: Omit<WireWritten, 'table'>,
	): Arrival | undefined {
		const { table } = modelClass;
		const { columns: keyColumns } = table.primaryKey;
		const stored = keyColumns.map(column => {
			const value = key[column];
			return value === undefined ? undefined : decodeWire(value);
		});
		const signature = table.storedSignature(keyColumns, stored);
		if (signature === null) return undefined;
		return {
			kind,
			columns,
			key: keyColumns.map((column, index) =>
				table.column(column).decode(stored[index]),
			),
			signature,
		};
	}

	/** The entries of the rows, as they are read now. Those a write of the page has too are shown again once it is over. */
	async entriesOf(
		modelClass: ModelClass<any>,
		arrivals: readonly Arrival[],
	): Promise<Entry[]> {
		const agains = arrivals.map(
			arrival => [arrival, this.again(modelClass, arrival)] as const,
		);
		// Before the row is read, and after: a write may begin meanwhile.
		this.showAfterWrites(modelClass, agains);
		const entries = await this.entriesNow(modelClass, arrivals);
		this.showAfterWrites(modelClass, agains);
		return entries;
	}

	/**
	 * Has each row shown again once every write of the page under way that has it too is over: only
	 * the row says then which came last, and whether the page's stood.
	 */
	private showAfterWrites(
		modelClass: ModelClass<any>,
		agains: readonly (readonly [
			Arrival,
			() => Promise<AfterCommitFailure[]>,
		])[],
	): void {
		for (const [{ signature }, again] of agains)
			Settlement.after(this.database, modelClass, signature, again);
	}

	/** What shows the row of `arrival` once more, under the key it has by then. */
	private again(
		modelClass: ModelClass<any>,
		arrival: Arrival,
	): () => Promise<AfterCommitFailure[]> {
		const model: Model | undefined =
			arrival.model ?? this.map.get(modelClass, arrival.signature);
		return async () => {
			try {
				return await this.follow(
					await this.entriesNow(modelClass, [
						RowsAgain.now(arrival, model),
					]),
				);
			} catch (error) {
				return [{ source: modelClass.name, error }];
			}
		};
	}

	private static now(arrival: Arrival, model: Model | undefined): Arrival {
		const signature = model?.$exists
			? model.$attributes.persistedKeySignature()
			: null;
		if (signature === null || signature === arrival.signature)
			return arrival;
		return {
			...arrival,
			key: model!.$attributes.persistedKey(),
			signature,
		};
	}

	/** One that a write of the page has passed on since is left to that write to tell. */
	private async entriesNow(
		modelClass: ModelClass<any>,
		arrivals: readonly Arrival[],
	): Promise<Entry[]> {
		const hydrator = new Hydrator<Model>(
			modelClass,
			modelClass.$generation,
			undefined,
		);
		try {
			const fresh = await this.read(modelClass, arrivals);
			const entries: Entry[] = [];
			for (const arrival of arrivals) {
				const { kind, signature } = arrival;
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
				} else if (kind === 'deleted') {
					entries.push(this.gone(modelClass, arrival));
				}
				// Else deleted since, which a later notice tells.
			}
			return entries;
		} finally {
			hydrator.over();
		}
	}

	/** A row nobody held is told of by a detached instance that has its key alone. */
	gone(modelClass: ModelClass<any>, arrival: Arrival): Entry {
		const { key, signature } = arrival;
		let model = arrival.model ?? this.map.get(modelClass, signature);
		if (model) {
			this.map.retire(model);
			model.$signals.gone(modelClass.table.columns.keys());
			model.$signals.dropped();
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

	/** What reads the rows' models, and the live values their classes decide, are put right. */
	async follow(entries: readonly Entry[]): Promise<AfterCommitFailure[]> {
		const seconds = new SecondInstances();
		for (const entry of entries) {
			if (entry.second)
				seconds.unite(entry, entry.model, entry.second, false);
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

	/** The rows as they are now, by key. A deleted one nobody holds is not asked for. */
	private read(
		modelClass: ModelClass<any>,
		arrivals: readonly Arrival[],
	): Promise<Map<string, Row>> {
		const asked = arrivals.filter(
			({ kind, signature }) =>
				kind !== 'deleted' ||
				this.map.get(modelClass, signature) !== undefined,
		);
		return rowsByKey(
			modelClass,
			asked.map(({ key }) => key),
		);
	}

	/** The row as it is now, on the instance held for it, or on the one held when it was deleted. */
	private come(
		modelClass: ModelClass<any>,
		{ kind: told, columns, signature, model: own }: Arrival,
		row: Row,
		hydrator: Hydrator<Model>,
	): Entry {
		const known = own ?? this.known(modelClass, signature, told);
		// One from before the last `Model.connect()` gives way to this read.
		const held =
			known?.$generation === modelClass.$generation ? known : undefined;
		const wasThere = held?.$exists === true;
		const before = wasThere ? { ...held.$attributes.all() } : {};
		const values = modelClass.table.decode(row);
		held?.$refreshed(values, { began: hydrator.began, isTold: true });
		// Held under the key it has by now: one that came back may have had another last.
		const second = held && this.map.register(held);
		const model = held ?? hydrator.modelOf(row);

		const kind =
			told === 'created' || (held && !wasThere) ? 'created' : 'updated';
		return {
			model,
			kind,
			changes: RowsAgain.changes(
				model,
				before,
				kind === 'updated' ? columns : [],
			),
			key: signature,
			at: Clock.now(),
			second,
		};
	}

	/** A row that came back is the object it was, whoever read it before this. */
	private known(
		modelClass: ModelClass<any>,
		signature: string,
		told: WriteKind,
	): Model | undefined {
		const holder: Model | undefined = this.map.get(modelClass, signature);
		if (holder && told !== 'created') return holder;
		return this.map.revive(modelClass, signature) ?? holder;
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
}
