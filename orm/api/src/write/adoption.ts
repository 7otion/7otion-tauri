import { Clock } from '../database/clock';
import type { Database } from '../database/database';
import { IdentityMap } from '../model/identity-map';
import type { Model } from '../model/model';
import { StandIns } from '../model/stand-ins';
import type { ModelClass } from '../model/types';
import type { Entry } from '../query/live';
import { SecondInstances } from './second-instances';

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
 * were written: a key may have passed from one row to another since. A second instance of a row
 * written, which a read beside the write made, stands for the row's own from then on.
 */
export class Adoption {
	/** Instances of rows that are gone, which no other entry tells of. */
	readonly strays: Entry[];
	/** Those of rows still there. */
	readonly seconds = new SecondInstances();
	private readonly map: IdentityMap;
	private readonly began = Clock.now();
	private readonly told = new Map<Entry, Entry>();

	constructor(database: Database, entries: readonly Entry[]) {
		this.map = IdentityMap.of(database);
		this.strays = this.straysAmong(entries);
		const lives = this.livesIn(entries);

		const secondsUnderOldKeys = this.underOldKeys(entries);

		for (const { model } of this.strays) this.map.retire(model);
		for (const life of lives.filter(Adoption.isOver)) this.end(life);
		this.carryOn(lives.filter(life => !Adoption.isOver(life)));
		for (const entry of entries) {
			const { model, second, ousted } = entry;
			if (model.$scope) continue;
			if (second) this.seconds.unite(entry, model, second, true);
			if (ousted) this.oust(entry, ousted);
		}
		for (const [entry, second] of secondsUnderOldKeys)
			this.seconds.unite(entry, entry.model, second, false);
	}

	/** `entry` gave its row the key `ousted` was held for, so the row that one shows is gone. */
	private oust(entry: Entry, ousted: Model): void {
		if (!ousted.$exists) return;
		this.map.retire(ousted);
		this.strays.push({
			...entry,
			model: ousted,
			kind: 'deleted',
			changes: {},
			isStray: true,
		});
	}

	/** What a read made outside the transaction while it ran made of a row it gave another key. */
	private underOldKeys(entries: readonly Entry[]): [Entry, Model][] {
		return entries.flatMap((entry): [Entry, Model][] => {
			const { model, kind, key, at } = entry;
			if (
				model.$scope ||
				kind !== 'updated' ||
				key === null ||
				key === model.$attributes.persistedKeySignature() ||
				this.map.isTakenBy(model.constructor, key, at)
			)
				return [];
			const second = this.heldAt(model, key, at);
			return second && second !== model ? [[entry, second]] : [];
		});
	}

	/** `entry` as it is told outside the transaction, of the shared instance. */
	shared(entry: Entry): Entry {
		const told = this.told.get(entry) ?? entry;
		return { ...told, model: StandIns.owner(told.model) };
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
			this.map.retire(shared);
		} else {
			shared = new (life.own.constructor as ModelClass)();
			shared.$attributes.accept(life.own.$attributes.all());
			const { key } = life.entries.at(-1)!;
			if (key !== null) this.map.gone(shared.constructor, key);
		}
		this.tell(life, shared);
	}

	/** Made where nobody holds one. Every key left is let go of before any is taken. */
	private carryOn(lives: readonly Life[]): void {
		const rekeyed: { shared: Model; entry: Entry }[] = [];
		for (const life of lives) {
			const { own } = life;
			const entry = life.entries.at(-1)!;
			const shared = life.shared ?? new (own.constructor as ModelClass)();
			const before = shared.$attributes.persistedKeySignature();
			this.adopt(shared, own, entry.at);
			if (!life.shared) shared.$stands(true);
			if (
				!life.shared ||
				shared.$attributes.persistedKeySignature() !== before
			) {
				this.map.leave(shared, before);
				rekeyed.push({ shared, entry });
			}
			this.tell(life, shared);
		}
		for (const { shared, entry } of rekeyed) {
			// Deleted by a write of its own, it has no key to hold.
			if (shared.$exists) this.hold(shared, entry);
		}
	}

	private adopt(shared: Model, own: Model, at: number): void {
		const open = shared.$attributes.adopt(own.$attributes, at, own.$scope!);
		for (const writer of open) {
			// Once every other undoing has run, the column's included.
			writer.onRollback(() => () => {
				const before = shared.$attributes.persistedKeySignature();
				this.adopt(shared, own, at);
				this.map.moved(shared, before);
				const { table } = shared.constructor as ModelClass;
				shared.$signals.committed([...table.columns.keys()]);
			});
		}
	}

	/** Not under a key that a write since `entry` gave another. */
	private hold(shared: Model, entry: Entry): void {
		const signature = shared.$attributes.persistedKeySignature();
		if (signature === null) return;
		const { constructor } = shared;
		if (
			this.map.isPassedBetween(
				constructor,
				signature,
				entry.at,
				this.began,
			)
		)
			return;
		const { replaced } = this.map.take(shared);
		if (!replaced) return;
		if (replaced.$attributes.wasReadSince(entry.at))
			this.seconds.unite(entry, shared, replaced, true);
		else this.oust(entry, replaced);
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
