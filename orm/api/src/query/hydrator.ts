import { Clock } from '../database/clock';
import type { Row } from '../database/statement';
import type { Database } from '../database/database';
import type { Transaction } from '../database/transaction';
import { Accessors } from '../model/accessors';
import { IdentityMap } from '../model/identity-map';
import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';

/** Turns a row into its model: the instance already held for that row, or a fresh one the map takes. */
export class Hydrator<M extends Model> {
	private readonly map: IdentityMap;

	/** The transaction whose own instances the rows become, since they may show what never commits. */
	private readonly scope: Transaction | null;

	/** On `Clock`, before the query was sent. */
	readonly began = Clock.tick();
	/** To call once no more rows come. */
	readonly over: () => void;
	private readonly database: Database;

	/**
	 * Made before the query is sent. `generation` is the query's: rows answered after
	 * `Model.connect()` switched files belong to the old one.
	 */
	constructor(
		private readonly modelClass: ModelClass<M>,
		private readonly generation: number,
		private readonly tx: Transaction | undefined,
	) {
		this.scope = tx?.ownsReads ? tx : null;
		this.database = modelClass.database;
		this.map = IdentityMap.of(this.scope ?? this.database);
		this.over = this.map.keep();
	}

	/** The models of the rows `answer` brings. */
	async hydrate(answer: Promise<readonly Row[]>): Promise<M[]> {
		try {
			const told: M[] = [];
			const models = (await answer).map(row => this.modelOf(row, told));
			if (this.tx && told.length > 0) this.readAgainAfter(this.tx, told);
			return models;
		} finally {
			this.over();
		}
	}

	/** `told` collects the models that show something they did not before. */
	modelOf(row: Row, told: M[] = []): M {
		const values = this.modelClass.table.decode(row);
		const signature = this.modelClass.table.keySignature(values);
		const found =
			signature === null
				? undefined
				: this.map.seenBy(
						this.modelClass,
						signature,
						this.began,
						this.tx,
					);
		const hasLeft = found?.hasLeft === true;

		const held = found?.model;
		// One from before the last `Model.connect()` is stale, and gives way to this read.
		if (held && held.$generation === this.generation) {
			const { tx, began } = this;
			if (held.$refreshed(values, { tx, began, isThere: !hasLeft }))
				told.push(held);
			return held;
		}

		const model = new this.modelClass();
		Accessors.assertUnshadowed(model);
		model.$attributes.accept(values, this.began);
		model.$stands(!hasLeft);
		model.$generation = this.generation;
		model.$scope = this.scope;
		if (!hasLeft) {
			this.map.register(model);
			told.push(model);
		}
		return model;
	}

	/** What was read in a transaction or savepoint that rolls back was never committed: the rows are read then as they are. */
	private readAgainAfter(tx: Transaction, models: readonly M[]): void {
		tx.onRollback(() => () => this.readAgain(models));
	}

	private async readAgain(models: readonly M[]): Promise<void> {
		const { modelClass, map } = this;
		const tx = this.tx?.isOpen ? this.tx : undefined;
		// A transaction's own instances end with it.
		if (this.scope && !tx) return;
		if (!this.database.isOpen || modelClass.$generation !== this.generation)
			return;

		// Read in a savepoint around the one rolled back, they may show what that one undoes.
		if (tx) this.readAgainAfter(tx, models);
		const signatures = new Map<M, string>();
		for (const model of models) {
			const signature = model.$attributes.persistedKeySignature();
			if (signature === null) continue;
			signatures.set(model, signature);
			// Taken for gone in a savepoint inside, its row may be there.
			if (!map.get(modelClass, signature)) map.register(model);
		}
		const { columns } = modelClass.table.primaryKey;
		const found = await modelClass.query().getForKeys(
			columns,
			[...signatures.keys()].map(model =>
				model.$attributes.persistedKey(),
			),
			tx,
		);
		const there = new Set(
			found.map(model => model.$attributes.persistedKeySignature()),
		);
		for (const [model, signature] of signatures)
			if (!there.has(signature)) map.retire(model);
	}
}
