import type { Database } from '../database/database';
import { IdentityMap } from '../model/identity-map';
import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import type { Entry } from '../query/live';

/** What a transaction's own instance wrote of one row, up to its deletion or the commit. */
interface Life {
	readonly own: Model;
	readonly entries: Entry[];
	/** The shared instance of the same row. */
	shared?: Model;
}

/**
 * Hands what a committed transaction wrote through its own instances to the shared instances of
 * the same rows. All of them are found before any changes, by the keys their rows had when they
 * were written: a key may have passed from one row to another since.
 */
export class Adoption {
	/** Second instances of deleted rows, which no other entry tells of. */
	readonly strays: readonly Entry[];
	private readonly map: IdentityMap;
	private readonly told = new Map<Entry, Entry>();

	constructor(database: Database, entries: readonly Entry[]) {
		this.map = IdentityMap.of(database);
		this.strays = this.straysAmong(entries);
		const lives = this.livesIn(entries);

		for (const { model } of this.strays) this.retire(model);
		for (const life of lives.filter(Adoption.isOver)) this.end(life);
		this.carryOn(lives.filter(life => !Adoption.isOver(life)));
	}

	/** `entry` as it is told outside the transaction, of the shared instance. */
	shared(entry: Entry): Entry {
		return this.told.get(entry) ?? entry;
	}

	/** A read made outside the transaction while it ran may have left another instance for a row it deleted. */
	private straysAmong(entries: readonly Entry[]): Entry[] {
		return entries.flatMap(entry => {
			if (entry.model.$scope || entry.kind !== 'deleted') return [];
			const other = this.heldAt(entry.model, entry.key, entry.at);
			return other && other !== entry.model
				? [{ ...entry, model: other, isStray: true }]
				: [];
		});
	}

	private livesIn(entries: readonly Entry[]): Life[] {
		const lives: Life[] = [];
		const latest = new Map<Model, Life>();
		for (const entry of entries) {
			const { model } = entry;
			if (!model.$scope) continue;
			let life = latest.get(model);
			// Deleted and saved again, it is another row.
			if (!life || entry.kind === 'created') {
				life = { own: model, entries: [] };
				latest.set(model, life);
				lives.push(life);
			}
			life.entries.push(entry);
		}

		for (const life of lives) {
			const first = life.entries[0]!;
			if (first.kind !== 'created')
				life.shared = this.heldAt(life.own, first.key, first.at);
		}
		const found = new Set(lives.map(life => life.shared));
		for (const life of lives) {
			if (life.shared || Adoption.isOver(life)) continue;
			// Read since, under the key it has now.
			const held = this.heldAt(
				life.own,
				life.own.$attributes.persistedKeySignature(),
				life.entries.at(-1)!.at,
			);
			if (found.has(held)) continue;
			life.shared = held;
			found.add(held);
		}
		return lives;
	}

	/** A deleted row nobody held is told of by a detached copy. */
	private end(life: Life): void {
		let { shared } = life;
		if (shared) {
			this.retire(shared);
		} else {
			shared = new (life.own.constructor as ModelClass)();
			shared.$attributes.accept(life.own.$attributes.all());
		}
		this.tell(life, shared);
	}

	/** Made where nobody holds one. Every key left is let go of before any is taken. */
	private carryOn(lives: readonly Life[]): void {
		const rekeyed: { shared: Model; at: number }[] = [];
		for (const life of lives) {
			const { own } = life;
			const { at } = life.entries.at(-1)!;
			const shared = life.shared ?? new (own.constructor as ModelClass)();
			const before = shared.$attributes.persistedKeySignature();
			shared.$attributes.adopt(own.$attributes, at, own.$scope!);
			if (!life.shared) shared.$exists = true;
			if (
				!life.shared ||
				shared.$attributes.persistedKeySignature() !== before
			) {
				this.map.forget(shared, before);
				rekeyed.push({ shared, at });
			}
			this.tell(life, shared);
		}
		for (const { shared, at } of rekeyed) {
			// Deleted by a write of its own, it has no key to hold.
			if (shared.$exists) this.hold(shared, at);
		}
	}

	/** Not under a key that a write since `at` gave another. */
	private hold(shared: Model, at: number): void {
		const signature = shared.$attributes.persistedKeySignature();
		if (signature === null) return;
		const holder = this.map.get(
			shared.constructor as ModelClass,
			signature,
		);
		if (holder === this.heldAt(shared, signature, at))
			this.map.register(shared);
	}

	/** Its row is gone: it says so, keeps no edits, and leaves the map. */
	private retire(model: Model): void {
		model.$exists = false;
		model.$signals.gone([]);
		const before = model.$attributes.shownSnapshot();
		model.$attributes.discard();
		this.map.forget(model, model.$attributes.persistedKeySignature());
		model.$edited(model.$attributes.shownChangedSince(before));
	}

	private tell(life: Life, shared: Model): void {
		for (const entry of life.entries)
			this.told.set(entry, { ...entry, model: shared });
	}

	private heldAt(
		of: Model,
		signature: string | null,
		moment: number,
	): Model | undefined {
		return signature === null
			? undefined
			: this.map.heldAt(of.constructor as ModelClass, signature, moment);
	}

	private static isOver({ entries }: Life): boolean {
		return entries.at(-1)!.kind === 'deleted';
	}
}
