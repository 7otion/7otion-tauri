import { Clock } from '../database/clock';
import type { Database } from '../database/database';
import type { Transaction } from '../database/transaction';
import type { Model } from './model';
import type { ModelClass } from './types';

interface Slot {
	modelClass: object;
	signature: string;
}

/** A write that gave a key to another instance, or to none. */
interface Passed {
	/** On `Clock`. */
	at: number;
	/** The instance held for the key until then. */
	from: Model | undefined;
}

/**
 * One instance per row, per database: two reads of one row give the same object. Held
 * weakly, so a row nobody references is collected and read afresh next time. An instance
 * with unsaved edits is pinned, so a half-edited row is never lost to collection.
 */
export class IdentityMap {
	private static readonly ofOwner = new WeakMap<
		Database | Transaction,
		IdentityMap
	>();

	/** Per class, not per table: two classes over one table are two shared instances. */
	private readonly held = new Map<object, Map<string, WeakRef<Model>>>();
	private readonly pinned = new Set<Model>();
	/** Per class and key, the writes not yet settled that passed it on, in order. */
	private readonly passed = new Map<object, Map<string, Passed[]>>();

	/** The instances whose rows were deleted, for a row that comes back to be the same object. */
	private readonly departed = new Map<object, Map<string, WeakRef<Model>>>();
	private readonly departedCollected = new FinalizationRegistry<Slot>(
		slot => {
			const rows = this.departed.get(slot.modelClass);
			if (rows?.get(slot.signature)?.deref() === undefined) {
				rows?.delete(slot.signature);
			}
		},
	);

	/** Drops a slot once its instance was collected, so a stale key is never handed out. */
	private readonly collected = new FinalizationRegistry<Slot>(slot => {
		const rows = this.held.get(slot.modelClass);
		if (rows?.get(slot.signature)?.deref() === undefined) {
			rows?.delete(slot.signature);
		}
	});

	/** The database's shared instances, or a transaction's own: one per row within it too. */
	static of(owner: Database | Transaction): IdentityMap {
		let map = IdentityMap.ofOwner.get(owner);
		if (!map) {
			map = new IdentityMap();
			IdentityMap.ofOwner.set(owner, map);
		}
		return map;
	}

	/** The map `model` belongs to: its transaction's when it was read in one, else its database's. */
	static holding(model: Model): IdentityMap {
		return IdentityMap.of(
			model.$scope ?? (model.constructor as ModelClass).database,
		);
	}

	/** `model` was held under `before`, and is now held under its key if its row exists. */
	moved(model: Model, before: string | null): void {
		this.forget(model, before);
		if (model.$exists) this.register(model);
	}

	/** The shared instance for `modelClass`'s row `signature`, while one is held. */
	get<M extends Model>(
		modelClass: ModelClass<M>,
		signature: string,
	): M | undefined {
		return this.held.get(modelClass)?.get(signature)?.deref() as
			M | undefined;
	}

	/** The instance held for `signature` at `moment`, on `Clock`, whichever writes gave the key to since. */
	heldAt<M extends Model>(
		modelClass: ModelClass<M>,
		signature: string,
		moment: number,
	): M | undefined {
		const next = this.passed
			.get(modelClass)
			?.get(signature)
			?.find(({ at }) => at > moment);
		return next
			? (next.from as M | undefined)
			: this.get(modelClass, signature);
	}

	/** Registers `model` under the key a write just gave it. Returns what undoes it, for a rollback. */
	take(model: Model): () => void {
		const signature = model.$attributes.persistedKeySignature();
		if (signature === null) return () => {};
		const from = this.register(model);
		const undo = this.pass(model.constructor, signature, from);
		return () => {
			undo();
			if (from) this.register(from);
		};
	}

	/** Forgets `model` under `signature`, which a write just took its row from. Returns what undoes the note of it, for a rollback. */
	leave(model: Model, signature: string | null): () => void {
		const { constructor } = model;
		if (
			signature === null ||
			this.get(constructor as ModelClass, signature) !== model
		)
			return () => {};
		this.forget(model, signature);
		this.depart(model, signature);
		return this.pass(constructor, signature, model);
	}

	/** Its row is gone, by no write of its own: it says so, keeps no edits, and is held no more. */
	retire(model: Model): void {
		model.$exists = false;
		model.$signals.gone([]);
		const before = model.$attributes.shownSnapshot();
		model.$attributes.discard();
		const signature = model.$attributes.persistedKeySignature();
		this.forget(model, signature);
		if (signature !== null) this.depart(model, signature);
		model.$edited(model.$attributes.shownChangedSince(before));
	}

	/** The instance the row `signature` had when it was deleted, held for it again; none once it was collected. */
	revive<M extends Model>(
		modelClass: ModelClass<M>,
		signature: string,
	): M | undefined {
		const rows = this.departed.get(modelClass);
		const model = rows?.get(signature)?.deref() as M | undefined;
		rows?.delete(signature);
		// A write that was rolled back, or that gave the row another key, left it with a row.
		if (!model || model.$exists) return undefined;
		this.register(model);
		return model;
	}

	private depart(model: Model, signature: string): void {
		const modelClass = model.constructor;
		let rows = this.departed.get(modelClass);
		if (!rows) {
			rows = new Map();
			this.departed.set(modelClass, rows);
		}
		rows.set(signature, new WeakRef(model));
		this.departedCollected.register(model, { modelClass, signature });
	}

	/** The classes an instance is or was held of. */
	classes(): object[] {
		return [...this.held.keys()];
	}

	/** Whether an instance of `modelClass` is held, or was when its row was deleted. */
	holds(modelClass: object): boolean {
		return (
			(this.held.get(modelClass)?.size ?? 0) > 0 ||
			(this.departed.get(modelClass)?.size ?? 0) > 0
		);
	}

	private pass(
		modelClass: object,
		signature: string,
		from: Model | undefined,
	): () => void {
		const keys = this.passed.get(modelClass) ?? new Map<string, Passed[]>();
		this.passed.set(modelClass, keys);
		const passed = { at: Clock.tick(), from };
		keys.set(signature, [...(keys.get(signature) ?? []), passed]);
		return () => {
			const others = (keys.get(signature) ?? []).filter(
				other => other !== passed,
			);
			if (others.length > 0) keys.set(signature, others);
			else keys.delete(signature);
		};
	}

	/** The writes up to `moment` are settled, so nobody asks who held a key before then. */
	settled(moment: number): void {
		for (const keys of this.passed.values()) {
			for (const [signature, passed] of keys) {
				const later = passed.filter(({ at }) => at > moment);
				if (later.length > 0) keys.set(signature, later);
				else keys.delete(signature);
			}
		}
	}

	/** `model` becomes the shared instance for its row. Returns the other one it replaced, if any was held. */
	register(model: Model): Model | undefined {
		const signature = model.$attributes.persistedKeySignature();
		if (signature === null) return undefined;
		const modelClass = model.constructor;

		let rows = this.held.get(modelClass);
		if (!rows) {
			rows = new Map();
			this.held.set(modelClass, rows);
		}
		const before = rows.get(signature)?.deref();
		if (before === model) return undefined;
		if (before) this.collected.unregister(before);

		rows.set(signature, new WeakRef(model));
		this.collected.register(model, { modelClass, signature }, model);
		return before;
	}

	/** `model` is no longer the shared instance for `signature`: its row was deleted or rekeyed. */
	forget(model: Model, signature: string | null): void {
		if (signature === null) return;
		const rows = this.held.get(model.constructor);
		if (rows?.get(signature)?.deref() !== model) return;

		rows.delete(signature);
		this.collected.unregister(model);
	}

	/** Kept alive while it has unsaved edits; released once it is clean again. */
	pin(model: Model, dirty: boolean): void {
		if (dirty) this.pinned.add(model);
		else this.pinned.delete(model);
	}

	/** Every instance with unsaved edits. */
	unsaved(): Model[] {
		return [...this.pinned];
	}
}
