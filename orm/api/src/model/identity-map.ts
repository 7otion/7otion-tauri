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
	/** Its row left the key, rather than another taking it. */
	isLeft: boolean;
	/** The transaction it was written in, unseen outside it until that commits. */
	tx: Transaction | undefined;
}

const NONE: readonly Passed[] = [];

/** The instance a read finds a row on. */
export interface Found<M extends Model> {
	model: M | undefined;
	/** The row has left the key since the read began. */
	hasLeft: boolean;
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
	/** Per class and key, the writes that passed it on, in order, while a moment of `asking` is before them. */
	private readonly passed = new Map<object, Map<string, Passed[]>>();
	/** The moments the reads and settlements under way may ask about: who held a key from then on. */
	private readonly asking = new Set<{ since: number }>();
	private prunedTo = 0;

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

	/** `model` was held under `before`, and is now held under its key if its row exists. Returns the other instance held for that. */
	moved(model: Model, before: string | null): Model | undefined {
		this.forget(model, before);
		return model.$exists ? this.register(model) : undefined;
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

	/**
	 * The instance a read made in `readIn` that `began` then finds the row `signature` on: the one
	 * held, or the one the row has left the key with since. What a transaction still open passed on
	 * is as it was to a read outside it.
	 */
	seenBy<M extends Model>(
		modelClass: ModelClass<M>,
		signature: string,
		began: number,
		readIn?: Transaction,
	): Found<M> {
		const unseen = this.unseen(modelClass, signature, began, readIn);
		const left = unseen.find(({ isLeft }) => isLeft);
		const isAsItWas =
			!left ||
			(IdentityMap.isOpen(left.tx) &&
				unseen.every(({ isLeft }) => isLeft));
		return isAsItWas
			? { model: this.get(modelClass, signature), hasLeft: false }
			: { model: left.from as M | undefined, hasLeft: true };
	}

	private static isOpen(tx: Transaction | undefined): boolean {
		return tx?.settledAt === null;
	}

	/** Whether a write passed `signature` on that a read outside every transaction did not see, having `began` before it. */
	isPassedSince(
		modelClass: object,
		signature: string,
		began: number,
	): boolean {
		return this.unseen(modelClass, signature, began).length > 0;
	}

	/** Whether the last write to pass `signature` on by `moment` gave it to another row. */
	isTakenBy(modelClass: object, signature: string, moment: number): boolean {
		const passed = this.passed.get(modelClass)?.get(signature) ?? [];
		const before = passed.filter(({ at }) => at <= moment);
		return before.at(-1)?.isLeft === false;
	}

	/** Whether a write passed `signature` on after `since`, up to `until`. */
	isPassedBetween(
		modelClass: object,
		signature: string,
		since: number,
		until: number,
	): boolean {
		const passed = this.passed.get(modelClass)?.get(signature) ?? [];
		return passed.some(({ at }) => at > since && at <= until);
	}

	private unseen(
		modelClass: object,
		signature: string,
		began: number,
		readIn?: Transaction,
	): readonly Passed[] {
		const passed = this.passed.get(modelClass)?.get(signature);
		if (!passed) return NONE;
		return passed.filter(
			({ at, tx }) =>
				at > began ||
				(tx !== undefined &&
					tx !== readIn &&
					(tx.settledAt === null || tx.settledAt > began)),
		);
	}

	/** Registers `model` under the key a write in `tx` just gave it. Returns the other instance held for it, and what undoes it, for a rollback. */
	take(
		model: Model,
		tx?: Transaction,
	): { replaced: Model | undefined; undo: () => void } {
		const signature = model.$attributes.persistedKeySignature();
		if (signature === null) return { replaced: undefined, undo: () => {} };
		// The row made now is another than the one deleted under the key before.
		const departed = this.departed.get(model.constructor);
		const before = departed?.get(signature);
		departed?.delete(signature);
		const replaced = this.register(model);
		const unpass = this.pass(model.constructor, signature, {
			from: replaced,
			isLeft: false,
			tx,
		});
		return {
			replaced,
			undo: () => {
				unpass();
				if (before) departed!.set(signature, before);
				if (replaced) this.register(replaced);
			},
		};
	}

	/** Forgets `model` under `signature`, which a write in `tx` just took its row from. Returns what undoes the note of it, for a rollback. */
	leave(
		model: Model,
		signature: string | null,
		tx?: Transaction,
	): () => void {
		const { constructor } = model;
		if (
			signature === null ||
			this.get(constructor as ModelClass, signature) !== model
		)
			return () => {};
		this.forget(model, signature);
		this.depart(model, signature);
		return this.pass(constructor, signature, {
			from: model,
			isLeft: true,
			tx,
		});
	}

	/** Its row is gone, by no write of its own: it says so, keeps no edits, and is held no more. */
	retire(model: Model): void {
		model.$stands(false);
		model.$signals.gone([]);
		model.$attributes.discard();
		this.leave(model, model.$attributes.persistedKeySignature());
		model.$repin();
	}

	/** The row `signature` is gone, and no instance was held for it. */
	gone(modelClass: object, signature: string): void {
		this.pass(modelClass, signature, {
			from: undefined,
			isLeft: true,
			tx: undefined,
		});
	}

	/** The instance the row `signature` had when it was deleted, to be held for it again; none once it was collected. */
	revive<M extends Model>(
		modelClass: ModelClass<M>,
		signature: string,
	): M | undefined {
		const rows = this.departed.get(modelClass);
		const model = rows?.get(signature)?.deref() as M | undefined;
		rows?.delete(signature);
		// A write that was rolled back, or that gave the row another key, left it with a row.
		return model?.$exists ? undefined : model;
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

	/** Every instance of `modelClass` held, and those held when their rows were deleted. */
	known<M extends Model>(modelClass: ModelClass<M>): M[] {
		const known = [this.held, this.departed].flatMap(rows =>
			[...(rows.get(modelClass)?.values() ?? [])].flatMap(
				ref => (ref.deref() as M | undefined) ?? [],
			),
		);
		return [...new Set(known)];
	}

	/** Whether an instance of the row `signature` is held, or was when it was deleted. */
	knows(modelClass: object, signature: string): boolean {
		return [this.held, this.departed].some(
			rows => rows.get(modelClass)?.get(signature)?.deref() !== undefined,
		);
	}

	private pass(
		modelClass: object,
		signature: string,
		how: Omit<Passed, 'at'>,
	): () => void {
		const keys = this.passed.get(modelClass) ?? new Map<string, Passed[]>();
		this.passed.set(modelClass, keys);
		const passed = { at: Clock.tick(), ...how };
		keys.set(signature, [...(keys.get(signature) ?? []), passed]);
		return () => {
			const others = (keys.get(signature) ?? []).filter(
				other => other !== passed,
			);
			if (others.length > 0) keys.set(signature, others);
			else keys.delete(signature);
		};
	}

	/** Keeps who held which key from now on, until what it returns is called. */
	keep(): () => void {
		const asked = { since: Clock.now() };
		this.asking.add(asked);
		return () => {
			this.asking.delete(asked);
			this.prune();
		};
	}

	private prune(): void {
		if (this.passed.size === 0) return;
		const oldest = Math.min(...[...this.asking].map(({ since }) => since));
		if (oldest === Infinity) {
			this.passed.clear();
			return;
		}
		if (oldest === this.prunedTo) return;
		this.prunedTo = oldest;
		for (const keys of this.passed.values()) {
			for (const [signature, passed] of keys) {
				const later = passed.filter(({ at }) => at > oldest);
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

	/** The models are connected to another database, or none, so what is unsaved here can be saved no more. */
	unpin(): void {
		this.pinned.clear();
	}

	/** Every instance with unsaved edits. */
	unsaved(): Model[] {
		return [...this.pinned];
	}
}
