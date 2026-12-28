import { Unawaited } from '../errors';
import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import {
	decidedBy,
	decidedElsewhere,
	type Decider,
	type Source,
} from '../query/collection.svelte';
import { LiveRegistry, type Entry, type Live } from '../query/live';
import type { KeyedRelation } from './keyed-relation';
import type { EagerConstraint } from './relation';

/** A loaded value of the relation: a list, or a to-one's row. */
interface Follower extends Live {
	readonly rows: readonly Model[];
}

/** A row and what a write did to it, for the values it may be in. */
export type Reaching = Pick<Entry, 'model' | 'kind' | 'changes' | 'was'>;

export interface Reach {
	/** Null when any key may be concerned. */
	keys: readonly string[] | null;
	asks: boolean;
	/** The row, when the key it had is not known: what holds it is concerned too. */
	leaves?: Model;
}

interface Place {
	key: string;
	ref: WeakRef<Follower>;
}

interface Waiting<R> {
	resolve(rows: readonly R[]): void;
	reject(error: unknown): void;
}

interface Held {
	plain?: LiveRelation<any>;
	shaped: WeakMap<EagerConstraint, LiveRelation<any>>;
}

export class LiveRelation<R extends Model> implements Live {
	private static readonly held = new WeakMap<
		LiveRegistry,
		WeakMap<KeyedRelation<any>, Held>
	>();

	private readonly members = new Map<string, Set<WeakRef<Follower>>>();
	private readonly places = new WeakMap<Live, Place>();
	private readonly collected = new FinalizationRegistry<Place>(place =>
		this.drop(place),
	);
	readonly decidingColumns: readonly string[] | null;
	readonly also: readonly Decider[];
	private readonly classes: readonly object[];
	private readonly bounded: boolean;
	private readonly shifts: boolean;
	/** False for rows that are copies, which no write reaches: any write to one asks for them again. */
	private readonly keyed: boolean;
	private asking: Map<Model, Waiting<R>[]> | null = null;
	/** The rows a rollback has put back under the key they had. */
	private undone: Reaching[] = [];

	private constructor(
		private readonly relation: KeyedRelation<R>,
		private readonly name: string,
		private readonly constraint: EagerConstraint | undefined,
		private readonly registry: LiveRegistry,
	) {
		this.decidingColumns = relation.decidingColumns(name, constraint);
		this.also = relation.others(name, constraint);
		this.bounded = relation.bounded(name, constraint);
		this.shifts = relation.shifts(name, constraint);
		this.keyed = relation.keyed(name, constraint);
		this.classes = [
			...new Set<object>([
				...relation.classes(),
				...this.also.map(({ modelClass }) => modelClass),
			]),
		];
		for (const modelClass of this.classes) registry.add(this, modelClass);
	}

	version(): number {
		return this.classes.reduce<number>(
			(sum, modelClass) => sum + this.registry.version(modelClass),
			0,
		);
	}

	static of<R extends Model>(
		relation: KeyedRelation<R>,
		name: string,
		constraint: EagerConstraint | undefined,
	): LiveRelation<R> {
		const registry = LiveRegistry.of(relation.relatedClass().database);
		let relations = LiveRelation.held.get(registry);
		if (!relations) {
			relations = new WeakMap();
			LiveRelation.held.set(registry, relations);
		}
		let held = relations.get(relation);
		if (!held) {
			held = { shaped: new WeakMap() };
			relations.set(relation, held);
		}

		let live = constraint ? held.shaped.get(constraint) : held.plain;
		if (!live) {
			live = new LiveRelation(relation, name, constraint, registry);
			if (constraint) held.shaped.set(constraint, live);
			else held.plain = live;
		}
		return live as LiveRelation<R>;
	}

	get modelClass(): ModelClass<R> {
		return this.relation.relatedClass();
	}

	sourceFor(
		parent: Model,
		key: string | null,
		own: Pick<Source<R>, 'unique' | 'matches'>,
	): Source<R> {
		return {
			...own,
			modelClass: this.modelClass,
			decidingColumns: this.keyed ? this.decidingColumns : null,
			bounded: this.bounded || !this.keyed,
			fetch: () => this.ask(parent),
			follow: (live, seen) => this.join(live, key, seen),
		};
	}

	async reconcile(entries: readonly Entry[], write: number): Promise<void> {
		const reached = new Map<Live, Entry[]>();
		const asked = new Set<Live>();
		let holders: Map<Model, Follower[]> | undefined;

		for (const entry of entries) {
			if (decidedElsewhere(this, entry)) {
				for (const live of this.everyone()) asked.add(live);
			}
			if (
				!this.relation
					.classes()
					.some(owned => owned === entry.model.constructor)
			) {
				continue;
			}
			const related = entry.model.constructor === this.modelClass;
			if (related && this.unmoved(entry)) continue;

			if (entry.kind !== 'deleted') this.followBack(entry);
			const { keys, asks, leaves } = this.relation.reach(entry);
			const isAnyones =
				keys === null ||
				(related && this.decidingColumns === null) ||
				(leaves && this.shifts);
			const lives = new Set(
				isAnyones
					? this.everyone()
					: keys.flatMap(key => this.under(key)),
			);
			if (leaves && !isAnyones) {
				holders ??= this.holders();
				for (const live of holders.get(leaves) ?? []) lives.add(live);
			}
			for (const live of lives) {
				if (asks) {
					asked.add(live);
					continue;
				}
				const mine = reached.get(live);
				if (mine) mine.push(entry);
				else reached.set(live, [entry]);
			}
		}

		const work = [...asked].map(live =>
			LiveRelation.kept(live, live.refetch()),
		);
		for (const [live, mine] of reached) {
			if (!asked.has(live))
				work.push(LiveRelation.kept(live, live.reconcile(mine, write)));
		}
		LiveRelation.raise(await Promise.all(work));
	}

	async refetch(): Promise<void> {
		LiveRelation.raise(
			await Promise.all(
				this.everyone().map(live =>
					LiveRelation.kept(live, live.refetch()),
				),
			),
		);
	}

	/** Where a transaction still open has the row's key half written, the values of the key it had ask again should it roll back. */
	followBack(row: Reaching): void {
		const columns = this.relation.keyedOn(row.model.constructor);
		const { database } = this.modelClass;
		row.model.$attributes.openWriterOf(columns)?.onRollback(() => {
			this.undone.push(row);
			if (this.undone.length > 1) return;
			// Once everything is undone. Nobody awaits it, so a failure goes to `Unawaited`.
			queueMicrotask(() => {
				const undone = this.undone.splice(0);
				if (!database.isOpen) return;
				// The key is still half written where only a savepoint after it was undone.
				for (const back of undone) this.followBack(back);
				this.registry
					.turn(() => this.askFor(undone))
					.catch(Unawaited.hand);
			});
		});
	}

	private async askFor(rows: readonly Reaching[]): Promise<void> {
		const lives = new Set(
			rows.flatMap(row => {
				const { keys } = this.relation.reach(row);
				return keys === null
					? this.everyone()
					: keys.flatMap(key => this.under(key));
			}),
		);
		LiveRelation.raise(
			await Promise.all(
				[...lives].map(live => LiveRelation.kept(live, live.refetch())),
			),
		);
	}

	/** What `work` failed with, unless `live` was released by then; null when it answered. */
	private static async kept(
		live: Live,
		work: Promise<void>,
	): Promise<{ reason: unknown } | null> {
		try {
			await work;
			return null;
		} catch (reason) {
			return live.released ? null : { reason };
		}
	}

	private static raise(
		settled: readonly ({ reason: unknown } | null)[],
	): void {
		const reasons = settled
			.filter(result => result !== null)
			.map(result => result.reason);
		if (reasons.length === 1) throw reasons[0];
		if (reasons.length > 1) {
			throw new AggregateError(
				reasons,
				reasons
					.map(reason =>
						reason instanceof Error
							? reason.message
							: String(reason),
					)
					.join('; '),
			);
		}
	}

	private unmoved(entry: Entry): boolean {
		return (
			this.keyed &&
			entry.kind === 'updated' &&
			!Object.keys(entry.changes).some(column => decidedBy(this, column))
		);
	}

	private join(
		live: Follower,
		key: string | null,
		seen: number | undefined,
	): () => void {
		if (key !== null) {
			const place = { key, ref: new WeakRef(live) };
			let refs = this.members.get(key);
			if (!refs) {
				refs = new Set();
				this.members.set(key, refs);
			}
			refs.add(place.ref);
			this.places.set(live, place);
			this.collected.register(live, place, live);
		}
		if (seen !== undefined && this.version() !== seen) {
			this.registry.catchUp(live);
		}
		return () => {
			const place = this.places.get(live);
			if (!place) return;
			this.places.delete(live);
			this.collected.unregister(live);
			this.drop(place);
		};
	}

	private drop({ key, ref }: Place): void {
		const refs = this.members.get(key);
		if (!refs) return;
		refs.delete(ref);
		if (refs.size === 0) this.members.delete(key);
	}

	private under(key: string): Follower[] {
		return LiveRelation.alive(this.members.get(key));
	}

	private everyone(): Follower[] {
		return [...this.members.values()].flatMap(refs =>
			LiveRelation.alive(refs),
		);
	}

	/** By each row held, the values that hold it. */
	private holders(): Map<Model, Follower[]> {
		const holders = new Map<Model, Follower[]>();
		for (const live of this.everyone()) {
			for (const row of live.rows) {
				const same = holders.get(row);
				if (same) same.push(live);
				else holders.set(row, [live]);
			}
		}
		return holders;
	}

	private static alive(
		refs: ReadonlySet<WeakRef<Follower>> | undefined,
	): Follower[] {
		const lives: Follower[] = [];
		for (const ref of refs ?? []) {
			const live = ref.deref();
			if (live) lives.push(live);
		}
		return lives;
	}

	private ask(parent: Model): Promise<readonly R[]> {
		parent.$relations.followKeyBack(this.name);
		if (this.bounded) {
			return this.load([parent]).then(found => found.get(parent) ?? []);
		}
		return new Promise((resolve, reject) => {
			if (!this.asking) {
				this.asking = new Map();
				queueMicrotask(() => void this.answer());
			}
			const waiting = this.asking.get(parent);
			if (waiting) waiting.push({ resolve, reject });
			else this.asking.set(parent, [{ resolve, reject }]);
		});
	}

	private async answer(): Promise<void> {
		const asking = this.asking!;
		this.asking = null;
		try {
			const found = await this.load([...asking.keys()]);
			for (const [parent, waiting] of asking) {
				for (const { resolve } of waiting)
					resolve(found.get(parent) ?? []);
			}
		} catch (error) {
			for (const waiting of asking.values()) {
				for (const { reject } of waiting) reject(error);
			}
		}
	}

	/** `constraint` for rows read again: a language removed since it was first asked is no error. */
	private static following(constraint: EagerConstraint): EagerConstraint {
		return query => constraint(query).followed();
	}

	private static rowsOf<R>(value: unknown): readonly R[] {
		if (Array.isArray(value)) return value as readonly R[];
		return value === null ? [] : [value as R];
	}

	private async load(
		parents: readonly Model[],
	): Promise<Map<Model, readonly R[]>> {
		const found = new Map<Model, readonly R[]>();
		await this.relation.eagerLoad(
			parents,
			this.name,
			(parent, value) => {
				found.set(parent, LiveRelation.rowsOf<R>(value));
			},
			this.constraint && LiveRelation.following(this.constraint),
		);
		return found;
	}
}
