import type { Row, Value } from '../database/statement';
import type { Transaction } from '../database/transaction';
import { OrmError } from '../errors';
import { Drafts } from '../model/draft';
import { DraftReaders } from '../model/draft-readers';
import type { Flight } from '../model/flights';
import { IdentityMap } from '../model/identity-map';
import type { Model } from '../model/model';
import type { Changes, ModelClass } from '../model/types';
import { Chunks } from '../sql/chunks';
import type { Conditions } from '../sql/conditions';
import type { Values } from '../sql/insert';
import { UpdateBuilder } from '../sql/update';
import { UpdateManyBuilder } from '../sql/update-many';
import { TextWriter } from '../translate/text-writer';
import { WriteLifecycle, type Landed } from './write-lifecycle';

/** One model's row, ready to send. */
interface PlannedRow<M> {
	model: M;
	/** The key the row has in the database now, encoded. Finds the row even when this update changes the key. */
	key: Value[];
	/** The columns to write, encoded. */
	set: Values;
	/** The same values as the model will hold them once stored, taken before sending. */
	sent: Record<string, unknown>;
	/** This update changes the row's primary key. */
	rekeyed: boolean;
	/** A `:before` handler edited the model, so its values are not `values` alone. */
	edited: boolean;
}

/** What the database said of the rows sent. */
export interface Answered<M> {
	/** The models whose rows were not there. */
	missing: M[];
	/** By model, the columns the database computes. */
	computed: Map<M, Record<string, unknown>>;
}

/**
 * Updates a list of models; one model is a list of one. If any row turns out to be
 * missing, the whole write fails and nothing of it stays.
 */
export class ModelUpdate<M extends Model> {
	/**
	 * A shared UPDATE picks each row's value with `CASE WHEN id = 1 THEN … WHEN id = 2 THEN …`.
	 * SQLite reads that list from the top for every row, so n rows cost n²; 500 keeps it fast.
	 */
	private static readonly ROWS_PER_STATEMENT = 500;

	/** What each model has on its way in this write. */
	private readonly flights = new Map<M, Flight>();
	/** The caller's transaction. */
	private given: Transaction | undefined;

	/**
	 * `only`: just those pending edits. `values`: these, past the draft, even if unchanged.
	 * `matching`: selects exactly the models' rows, for one UPDATE. `:before` edits always go too.
	 */
	constructor(
		private readonly modelClass: ModelClass<M>,
		private readonly options: {
			only?: readonly string[];
			values?: (model: M) => Readonly<Record<string, unknown>>;
			matching?: Conditions;
		} = {},
	) {}

	/** The updated models, or what `answer` makes of them; an `AfterCommitError` carries the same. */
	write(given: readonly M[], tx?: Transaction): Promise<M[]>;
	write<R>(
		given: readonly M[],
		tx: Transaction | undefined,
		answer: (written: M[]) => R,
	): Promise<R>;
	async write<R>(
		given: readonly M[],
		tx?: Transaction,
		answer?: (written: M[]) => R,
	): Promise<R | M[]> {
		const result = answer ?? ((written: M[]) => written);
		const models = Drafts.models(given);
		for (const model of models) {
			model.$assertWritable(tx);
			model.$assertStored('update');
		}

		this.given = tx;
		const changed = this.withChanges(models);
		if (changed.length === 0) return result([]);

		for (const model of changed) {
			const values = this.columnsOf(model).map(
				column => [column, this.valueOf(model, column)] as const,
			);
			const flight = model.$attributes.flights.begin();
			this.flights.set(model, flight);
			model.$attributes.carry(flight, Object.fromEntries(values));
		}
		try {
			return await DraftReaders.writing(() =>
				WriteLifecycle.around(
					this.modelClass,
					'updated',
					// One row, not one statement: an UPDATE of two rows may write one and find the other
					// missing, and the written one must then be rolled back, which needs a transaction.
					{
						tx,
						models: changed,
						oneStatement:
							changed.length === 1 && !this.modelClass.$language,
					},
					async lifecycle =>
						result(await this.within(lifecycle, changed)),
				),
			);
		} finally {
			for (const [model, flight] of this.flights)
				model.$attributes.arrived(flight);
		}
	}

	private async within(
		lifecycle: WriteLifecycle<M>,
		models: readonly M[],
	): Promise<M[]> {
		const { table } = this.modelClass;
		const limited =
			this.options.only !== undefined ||
			this.options.values !== undefined;
		const before = limited
			? models.map(model => model.$attributes.pendingSnapshot())
			: [];
		await lifecycle.start(
			models,
			models.map(model => [model, this.changesOf(model)] as const),
		);

		// Planned only now: a `:before` handler may have changed the models, and its edits are
		// written too. One that deleted a model fails the write, as a row found missing does.
		for (const model of models) model.$assertStored('update');
		const rows = this.plan(
			models,
			models.map((model, index) =>
				limited ? ModelUpdate.editedBy(model, before[index]!) : [],
			),
		);
		if (rows.length === 0) return [];

		const stamp = table.readBackAll(
			table.timestamps.updateStamp(new Date()),
		);
		lifecycle.sending(rows.map(({ model }) => model));
		for (const { model, sent } of rows)
			model.$attributes.carry(this.flights.get(model)!, sent);

		const { missing, computed } = await this.send(rows, stamp, lifecycle);
		lifecycle.answered();
		if (missing.length > 0) throw this.missingError(missing, rows.length);

		const landed: Landed<M>[] = rows.map(row => {
			const { sent, rekeyed } = row;
			const model = this.instanceOf(row);
			const keyBefore = model.$attributes.persistedKeySignature();
			const calculated = computed.get(row.model) ?? {};
			const changes = this.changesBetween(model, {
				...sent,
				...stamp,
				...this.recomputed(model, calculated),
			});
			// Marks as saved what the statement carried. A column the app assigned while it
			// was running was not carried, so it stays unsaved.
			model.$attributes.written(
				sent,
				{ ...stamp, ...calculated },
				lifecycle.tx,
			);
			row.model.$attributes.arrived(this.flights.get(row.model)!);
			let replaced: Model | undefined;
			if (
				rekeyed &&
				model.$attributes.persistedKeySignature() !== keyBefore
			) {
				const { tx } = lifecycle;
				const map = IdentityMap.holding(model);
				const left = map.leave(model, keyBefore, tx);
				const taken = map.take(model, tx);
				for (const undo of [left, taken.undo]) tx?.onRollback(undo);
				replaced = taken.replaced;
			}
			model.$repin();
			return { model, changes, replaced };
		});

		await lifecycle.finish(landed);
		return landed.map(({ model }) => model);
	}

	/** The model of the row the write reached: another, where the key it was sent with has passed to a row made while it waited its turn. */
	private instanceOf({ model, key }: PlannedRow<M>): M {
		const { table } = this.modelClass;
		const reached = table.storedSignature(table.primaryKey.columns, key);
		const isIts =
			model.$exists &&
			model.$attributes.persistedKeySignature() === reached;
		if (isIts || reached === null) return model;
		return (
			IdentityMap.holding(model).get(this.modelClass, reached) ?? model
		);
	}

	/** The columns this write carries for `model` as they stand, each from its committed value to the one it writes. */
	private changesOf(model: M): Changes<M> {
		return this.changesBetween(
			model,
			Object.fromEntries(
				this.columnsOf(model).map(column => [
					column,
					this.valueOf(model, column),
				]),
			),
		);
	}

	private valueOf(model: M, column: string): unknown {
		const values = this.options.values?.(model);
		return values && column in values
			? values[column]
			: model.$attributes.draftValue(column);
	}

	/** The edits a `:before` handler made on `model`'s draft since `before` was taken. */
	private static editedBy<M extends Model>(
		model: M,
		before: Readonly<Record<string, unknown>>,
	): string[] {
		const dirty = model.$attributes.dirty();
		return model.$attributes
			.pendingChangedSince(before)
			.filter(column => dirty.includes(column));
	}

	private changesBetween(
		model: M,
		values: Readonly<Record<string, unknown>>,
	): Changes<M> {
		const changes: Record<string, { from: unknown; to: unknown }> = {};
		for (const [column, to] of Object.entries(values)) {
			changes[column] = { from: this.heldBy(model, column), to };
		}
		return changes as Changes<M>;
	}

	/**
	 * The models with something to write. Two changed instances of one row, a transaction's
	 * own and the shared one, are refused: a shared UPDATE has one `WHEN` per row.
	 */
	private withChanges(models: readonly M[]): M[] {
		const changed = models.filter(
			model => this.columnsOf(model).length > 0,
		);

		const rows = new Set<string | null>();
		for (const model of changed) {
			const key = model.$attributes.persistedKeySignature();
			if (rows.has(key)) {
				throw new OrmError(
					`[orm] Two ${this.modelClass.name} instances of the row ` +
						`${model.$attributes.persistedKey().join('/')} were given, each with changes: one read ` +
						'inside a transaction, one outside it. Save them one after the other.',
				);
			}
			rows.add(key);
		}
		return changed;
	}

	/** The columns this write carries for `model`: `values`' columns, or its pending edits within `only` when given. */
	private columnsOf(model: M): string[] {
		const { only, values } = this.options;
		if (values) return Object.keys(values(model));
		const unsent = this.modelClass.table.timestamps.without(
			this.unsentOf(model),
		);
		return only ? unsent.filter(column => only.includes(column)) : unsent;
	}

	private unsentOf(model: M): string[] {
		const { $attributes } = model;
		if (!this.given) return $attributes.unsent(this.flights.get(model));
		// In the caller's transaction the writes before this one were awaited, but may have gone
		// through the row's other instance there.
		const other = model.$otherIn(this.given);
		return other
			? $attributes.unsentIn(this.given, other.$attributes)
			: $attributes.dirty();
	}

	/** `edited[i]` are the columns a `:before` handler edited on `models[i]`, written from the draft. */
	private plan(
		models: readonly M[],
		edited: readonly (readonly string[])[],
	): PlannedRow<M>[] {
		const { table } = this.modelClass;
		const keyColumns = table.primaryKey.columns;
		const rows: PlannedRow<M>[] = [];

		for (const [index, model] of models.entries()) {
			const columns = [
				...new Set([...this.columnsOf(model), ...edited[index]!]),
			];
			if (columns.length === 0) continue;

			const values = Object.fromEntries(
				columns.map(column => [
					column,
					edited[index]!.includes(column)
						? model.$attributes.draftValue(column)
						: this.valueOf(model, column),
				]),
			);
			rows.push({
				model,
				key: keyColumns.map(column =>
					table
						.column(column)
						.encode(model.$attributes.persisted(column)),
				),
				set: table.encode(values),
				sent: table.readBackAll(values),
				rekeyed: columns.some(column => keyColumns.includes(column)),
				edited: edited[index]!.length > 0,
			});
		}
		return rows;
	}

	/**
	 * Groups the rows into UPDATEs. A row whose primary key changes gets an UPDATE of its own:
	 * in a shared one, rows moving onto each other's keys would collide. The rest share
	 * UPDATEs, as many rows per statement as SQLite's limit on bound values allows.
	 */
	private statements(rows: readonly PlannedRow<M>[]): PlannedRow<M>[][] {
		const rekeyed = rows.filter(row => row.rekeyed).map(row => [row]);
		const shared = rows.filter(row => !row.rekeyed);
		if (shared.length === 0) return rekeyed;

		const keys = this.modelClass.table.primaryKey.columns.length;
		const columns = new Set(shared.flatMap(({ set }) => Object.keys(set)))
			.size;
		// Bound values per row: for each column, the key and the value in its CASE; then the key once more in the WHERE.
		const byParams = Chunks.sizeFor(columns * (keys + 1) + keys);
		return [
			...rekeyed,
			...Chunks.sized(
				shared,
				Math.min(byParams, ModelUpdate.ROWS_PER_STATEMENT),
			),
		];
	}

	/** Sends the UPDATEs, or for versions what writes their texts. */
	private async send(
		rows: readonly PlannedRow<M>[],
		stamp: Record<string, unknown>,
		{ tx, hadBeforeHandler }: WriteLifecycle<M>,
	): Promise<Answered<M>> {
		const { table, database, $language } = this.modelClass;
		if ($language)
			return new TextWriter(this.modelClass, $language, tx).write(rows);

		const stamped = table.encode(stamp);
		const missing: M[] = [];
		const computed = new Map<M, Record<string, unknown>>();
		const keyColumns = table.primaryKey.columns;
		const returned =
			table.computed.length === 0
				? []
				: [...keyColumns, ...table.computed];
		const take = (
			statement: readonly PlannedRow<M>[],
			answered: readonly Row[],
		): void => {
			const byKey = new Map(
				statement.map(row => [
					table.storedSignature(keyColumns, row.key),
					row.model,
				]),
			);
			for (const row of answered) {
				const model =
					statement.length === 1
						? statement[0]!.model
						: byKey.get(
								table.storedSignature(
									keyColumns,
									keyColumns.map(column => row[column]),
								),
							);
				if (!model) continue;
				const decoded = table.decode(row);
				computed.set(
					model,
					Object.fromEntries(
						table.computed.map(column => [column, decoded[column]]),
					),
				);
			}
		};

		const { matching } = this.options;
		// Past a `:before` handler, which may have changed what it matches, the rows go by their keys.
		if (
			matching &&
			!hadBeforeHandler &&
			rows.every(({ rekeyed, edited }) => !rekeyed && !edited)
		) {
			const answer = await database.run(
				UpdateBuilder.table(table.name)
					.set({ ...rows[0]!.set, ...stamped })
					.matching(matching)
					.returning(...returned),
				tx,
			);
			take(rows, answer.rows);
			return {
				missing:
					answer.affected < rows.length
						? await this.findMissing(rows, tx)
						: [],
				computed,
			};
		}

		for (const statement of this.statements(rows)) {
			if (statement.length === 1) {
				const [row] = statement as [PlannedRow<M>];
				const answer = await database.run(
					this.whereKey(
						UpdateBuilder.table(table.name).set({
							...row.set,
							...stamped,
						}),
						row.key,
					).returning(...returned),
					tx,
				);
				if (answer.affected === 0) missing.push(row.model);
				take(statement, answer.rows);
				continue;
			}

			const answer = await database.run(
				UpdateManyBuilder.table(table.name, keyColumns)
					.rows(statement.map(({ key, set }) => ({ key, set })))
					.shared(stamped)
					.returning(...returned),
				tx,
			);
			take(statement, answer.rows);
			// SQLite counts every row the WHERE found, even one whose values did not change,
			// so fewer than sent means some rows are missing. A SELECT finds which.
			if (answer.affected < statement.length) {
				missing.push(...(await this.findMissing(statement, tx)));
			}
		}
		return { missing, computed };
	}

	private recomputed(
		model: M,
		values: Readonly<Record<string, unknown>>,
	): Record<string, unknown> {
		const { table } = this.modelClass;
		return Object.fromEntries(
			Object.entries(values).filter(
				([column, value]) =>
					!table
						.column(column)
						.same(this.heldBy(model, column), value),
			),
		);
	}

	/** What the row holds in `column` before this write, which in the caller's transaction another instance may know better. */
	private heldBy(model: M, column: string): unknown {
		return this.given
			? model.$heldIn(this.given, column)
			: model.$attributes.get(column);
	}

	private whereKey(
		builder: UpdateBuilder,
		key: readonly Value[],
	): UpdateBuilder {
		return this.modelClass.table.primaryKey.columns.reduce(
			(located, column, index) => located.where(column, key[index]!),
			builder,
		);
	}

	/** The models among `rows` whose row is not in the table. */
	private async findMissing(
		rows: readonly PlannedRow<M>[],
		tx: Transaction | undefined,
	): Promise<M[]> {
		const { table } = this.modelClass;
		const keyColumns = table.primaryKey.columns;
		const present = new Set<string | null>();

		for (const chunk of Chunks.of(
			rows.map(({ model }) => model.$attributes.persistedKey()),
			keyColumns.length,
		)) {
			const found = await this.modelClass
				.query()
				.select(...(keyColumns as never[]))
				.whereAnyOf(keyColumns, chunk)
				.rows(tx);
			for (const row of found) {
				present.add(table.keySignature(table.decode(row)));
			}
		}

		return rows
			.map(({ model }) => model)
			.filter(
				model =>
					!present.has(model.$attributes.persistedKeySignature()),
			);
	}

	private missingError(missing: readonly M[], of: number): OrmError {
		const keys = missing
			.map(model => model.$attributes.persistedKey().join('/'))
			.join(', ');
		return new OrmError(
			`[orm] ${missing.length} of ${of} ${this.modelClass.table.name} rows no longer exist, ` +
				`so nothing was written: ${keys}.`,
		);
	}
}
