import type { Transaction } from '../database/transaction';
import { OrmError, Unawaited } from '../errors';
import {
	Collection,
	LiveCollection,
	type Source,
} from '../query/collection.svelte';
import { EagerLoader, type EagerPaths } from '../query/eager-loader';
import { LiveRegistry } from '../query/live';
import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import { refuseRelation } from '../translate/refusals';
import { LiveLookup } from './live-lookup';
import type { EagerConstraint } from './relation';

/** What a relation held, and the lookup keeping it right. */
interface Held {
	had: boolean;
	value: unknown;
	lookup: LiveLookup<any> | undefined;
	/** The app's transaction it was read in, which left nothing following it. */
	readIn: Transaction | undefined;
}

/** The one load of a relation whose result is still wanted. */
interface Awaited {
	readonly token: number;
	/** A result from outside the transaction it reads in was dropped for it. */
	hasDropped: boolean;
}

export class LoadedRelations {
	private readonly related = new Map<string, unknown>();
	/** The to-one values kept right after each commit, by relation. */
	private readonly lookups = new Map<string, LiveLookup<any>>();
	/** For a value no source follows, the app's transaction it was read in. */
	private readonly readIn = new Map<string, Transaction>();
	/** For a list read in a transaction, the live one it replaced, which holds its rows once that commits. */
	private readonly standing = new WeakMap<object, LiveCollection<Model>>();

	/** The loads on their way, by path: a second call for one joins it. */
	private readonly promises = new Map<string, Promise<unknown>>();

	private lastIssued = 0;
	private readonly awaited = new Map<string, Awaited>();

	/** The load begun last per relation. A dropped load waits for it: two retrying at once drop each other's without end. */
	private readonly running = new Map<string, Promise<unknown>>();

	readonly paths = new Map<string, EagerConstraint | undefined>();

	constructor(private readonly model: Model) {}

	has(name: string): boolean {
		return this.related.has(name);
	}

	held(name: string): unknown {
		return this.related.get(name);
	}

	/** @internal Under `tx`, the load it takes over from is wanted again after a rollback. */
	startLoad(name: string, tx?: Transaction): number {
		const before = this.awaited.get(name);
		const load: Awaited = { token: ++this.lastIssued, hasDropped: false };
		this.awaited.set(name, load);
		tx?.onRollback(() => {
			if (this.awaited.get(name) === load) {
				if (before) this.awaited.set(name, before);
				else this.awaited.delete(name);
			}
			if (load.hasDropped) this.pointOnceUndone(name);
		});
		return load.token;
	}

	/**
	 * @internal Dropped unless that load is still awaited, or a newer one is and nothing is held yet,
	 * which the newer one's answer then replaces; followed through `source` unless read
	 * in a developer transaction. Under `tx`, what it replaces is kept for a rollback to put back.
	 */
	deliver(
		name: string,
		value: unknown,
		token: number,
		tx?: Transaction,
		source?: Source<any>,
	): void {
		const awaited = this.awaited.get(name);
		if (
			awaited?.token !== token &&
			(awaited === undefined || this.related.has(name))
		) {
			if (awaited && !tx) awaited.hasDropped = true;
			return;
		}

		const live = source !== undefined && !tx?.ownsReads;
		const followed: Source<any> | undefined = live
			? {
					...source,
					complete: rows => this.loadBeneath(name, rows),
					isHeld: () => this.model.$isConnected,
				}
			: undefined;
		const before: Held = {
			had: this.related.has(name),
			value: this.related.get(name),
			lookup: this.lookups.get(name),
			readIn: this.readIn.get(name),
		};
		// A list handed out goes on as the relation's, so what shows it follows every later load.
		const standing = Array.isArray(value)
			? this.standingOf(before.value)
			: undefined;
		if (tx?.ownsReads) this.readIn.set(name, tx);
		else this.readIn.delete(name);
		if (standing && followed && !tx) {
			this.model.$signals.relate(() =>
				standing.renew(followed, value as Model[]),
			);
			if (before.value === standing) return;
			LoadedRelations.release(before);
			this.related.set(name, standing);
			this.model.$signals.pointed(name);
			return;
		}

		const held = Array.isArray(value)
			? followed
				? new LiveCollection(followed, value)
				: new Collection(value)
			: value;
		const lookup: LiveLookup<any> | undefined =
			followed && !Array.isArray(value)
				? new LiveLookup(followed, value as Model | null, next => {
						// One a transaction replaced goes on for a rollback to put back.
						if (this.lookups.get(name) === lookup)
							this.follow(name, next);
					})
				: undefined;

		this.related.set(name, held);
		if (lookup) this.lookups.set(name, lookup);
		else this.lookups.delete(name);
		if (before.had && before.value !== held) {
			if (tx?.isOpen) tx.notify(() => this.model.$signals.pointed(name));
			else this.model.$signals.pointed(name);
		}

		if (!tx) {
			LoadedRelations.release(before);
			return;
		}
		if (standing) this.standing.set(held as object, standing);
		// Put back only while this is still what is held: a newer value is not undone.
		tx.onRollback(() => {
			if (this.related.get(name) !== held) return;
			LoadedRelations.release({ value: held, lookup });
			if (before.had) {
				if (before.lookup) {
					this.related.set(name, before.lookup.value);
					this.lookups.set(name, before.lookup);
				} else {
					this.related.set(name, before.value);
					this.lookups.delete(name);
				}
				this.forget(name);
				this.model.$signals.pointed(name);
				if (before.readIn) this.readIn.set(name, before.readIn);
				else this.readIn.delete(name);
				// Committed while this one ran, it left the rows of a transaction that is over.
				if (before.readIn && !before.readIn.isOpen)
					this.pointOnceUndone(name);
			} else {
				this.clear(name);
			}
		});
		tx.onCommit(`${this.modelClass().name}.${name}`, async () => {
			const now = this.related.get(name);
			if (now === held && standing) {
				LoadedRelations.release({ value: held, lookup });
				if (followed)
					standing.renew(followed, (held as Collection<Model>).rows);
				this.related.set(name, standing);
				this.model.$signals.pointed(name);
			}
			if (now === before.value) {
				if (this.lookups.get(name) !== before.lookup)
					before.lookup?.release();
			} else if (
				before.value !== standing ||
				(now !== held && this.standingOf(now) !== standing)
			) {
				LoadedRelations.release(before);
			}
			if (!live && now === held) await this.pointAgain([name]);
		});
	}

	/** The live list `value` is, or stands in for until its transaction commits. */
	private standingOf(value: unknown): LiveCollection<Model> | undefined {
		const list =
			value instanceof Collection
				? (this.standing.get(value) ?? value)
				: undefined;
		return list instanceof LiveCollection && !list.released
			? list
			: undefined;
	}

	/** A load already on its way is from before, so its result is dropped. */
	clear(name: string): boolean {
		this.awaited.delete(name);
		this.forget(name);
		LoadedRelations.release({
			value: this.related.get(name),
			lookup: this.lookups.get(name),
		});
		this.lookups.delete(name);
		this.readIn.delete(name);
		const had = this.related.delete(name);
		if (had) this.model.$signals.pointed(name);
		return had;
	}

	/** A value no longer held stops following the database. */
	private static release({
		value,
		lookup,
	}: Pick<Held, 'value' | 'lookup'>): void {
		if (value instanceof Collection) value.release();
		lookup?.release();
	}

	/** Holds what a commit put right; a load on its way is newer, and still lands. */
	private follow(name: string, value: unknown): void {
		this.related.set(name, value);
		this.model.$signals.pointed(name);
	}

	/** Loads beneath `rows` what `name` was loaded with beneath it: `posts.comments` loads `comments` on posts that joined `posts`. */
	private async loadBeneath(
		name: string,
		rows: readonly Model[],
	): Promise<void> {
		const beneath = new Map<string, EagerConstraint | undefined>();
		for (const [path, constraint] of this.paths) {
			if (path.startsWith(`${name}.`))
				beneath.set(path.slice(name.length + 1), constraint);
		}
		const relatedClass = this.modelClass().$relation(name).relatedClass?.();
		if (beneath.size === 0 || rows.length === 0 || !relatedClass) return;
		await new EagerLoader(beneath, undefined, 'kept').load(
			rows,
			relatedClass,
		);
	}

	/** A to-one whose row was deleted reads as null. */
	read(name: string): unknown {
		refuseRelation(this.modelClass(), name);
		if (this.related.has(name)) {
			const held = this.related.get(name);
			if (held === null || held instanceof Collection) return held;
			(held as Model).$signals.readExists();
			return (held as Model).$exists ? held : null;
		}

		throw new OrmError(
			`[orm] ${this.modelClass().name}.${name} is not loaded. Load it with ` +
				`with('${name}') on the query, or await load('${name}') on the instance.`,
		);
	}

	load(path: string, tx?: Transaction): Promise<unknown> {
		// Not shared across the transaction's edge: rows it reads may never be committed.
		if (tx) return this.loadUntilHeld(path, tx);

		const handed = this.promises.get(path);
		if (handed) return handed;

		const loading: Promise<unknown> = this.loadUntilHeld(path).finally(
			() => {
				if (this.promises.get(path) === loading)
					this.promises.delete(path);
			},
		);
		this.promises.set(path, loading);
		return loading;
	}

	/** A to-one holding a row since deleted holds nothing. */
	holds(path: string): boolean {
		let models: Model[] = [this.model];
		for (const name of path.split('.')) {
			const next: Model[] = [];
			for (const model of models) {
				if (!model.$relations.has(name)) return false;
				const held = model.$relations.held(name);
				if (
					!(held instanceof Collection) &&
					(held as Model | null)?.$exists === false
				) {
					return false;
				}
				for (const related of Collection.modelsIn(held))
					next.push(related);
			}
			models = next;
		}
		return true;
	}

	/** A value is swapped only once its replacement has arrived. */
	async refreshAffected(
		columns: readonly string[],
		tx?: Transaction,
	): Promise<void> {
		const relations = this.modelClass().relations;

		// A load still on its way counts: it reads by the old key, and its answer is dropped for this one.
		const affected = Object.keys(relations).filter(
			name =>
				(this.related.has(name) || this.running.has(name)) &&
				relations[name]!.ownerColumns().some(column =>
					columns.includes(column),
				),
		);

		await this.whileConnected(() =>
			Promise.all(
				affected.map(name => this.replay(this.recordedUnder(name), tx)),
			),
		);
	}

	/** Runs `reload`; one cut off as its database was closed or left is no failure, since nothing shows what it was for. */
	private async whileConnected(
		reload: () => Promise<unknown>,
	): Promise<void> {
		try {
			await reload();
		} catch (error) {
			if (this.model.$isConnected) throw error;
		}
	}

	/** After a commit that changed `columns`, the loaded relations keyed off them point again. Returns the relations changed. */
	followKeys(
		columns: readonly string[],
	): Promise<{ model: Model; name: string }[]> {
		const relations = this.modelClass().relations;
		return this.pointAgain(
			Object.keys(relations).filter(
				name =>
					this.related.has(name) &&
					relations[name]!.ownerColumns().some(column =>
						columns.includes(column),
					),
			),
		);
	}

	/**
	 * `names` read again as shared where they hold a transaction's value or the wrong row: a
	 * to-one from the identity map where it can be. Returns the relations now holding another value.
	 */
	private async pointAgain(
		names: readonly string[],
	): Promise<{ model: Model; name: string }[]> {
		const relations = this.modelClass().relations;
		const changed: { model: Model; name: string }[] = [];
		const query: string[] = [];

		for (const name of names) {
			const relation = relations[name]!;
			const value = this.related.get(name);
			if (value instanceof Collection) {
				query.push(name);
				continue;
			}
			const held = value as Model | null;
			this.followKeyBack(name);
			const constraint = this.paths.get(name);
			const source = relation.sourceFor(this.model, name, constraint);
			const isRight =
				held !== null &&
				!held.$scope &&
				held.$exists &&
				source?.matches?.(held) === true;
			const found = isRight
				? held
				: relation.fromMap(this.model, constraint);
			if (found === undefined) {
				query.push(name);
				continue;
			}
			// Followed by the key it has now, also where that finds the same.
			this.deliver(name, found, this.startLoad(name), undefined, source);
			if (found === held) continue;
			if (found) await this.loadBeneath(name, [found]);
			changed.push({ model: this.model, name });
		}

		if (query.length > 0) {
			const before = new Map(
				query.map(name => [name, this.related.get(name)]),
			);
			await this.whileConnected(() =>
				Promise.all(
					query.map(name => this.replay(this.recordedUnder(name))),
				),
			);
			for (const name of query) {
				if (this.related.get(name) !== before.get(name))
					changed.push({ model: this.model, name });
			}
		}
		return changed;
	}

	/** @internal `name` was read by a key that a transaction other than `tx` may yet take back: it is pointed again should it. */
	followKeyBack(name: string, tx?: Transaction): void {
		const writer = this.model.$attributes.openWriterOf(
			this.modelClass().$relation(name).ownerColumns(),
		);
		if (!writer || writer === tx) return;
		writer.onRollback(() => this.pointOnceUndone(name));
	}

	/**
	 * Points `name` again once everything a rollback undoes is undone, the key included; nobody
	 * awaits that, so a failure goes to `Unawaited`.
	 */
	private pointOnceUndone(name: string): void {
		const { database } = this.modelClass();
		queueMicrotask(() => {
			if (!database.isOpen || !this.related.has(name)) return;
			this.pointAgain([name]).catch(Unawaited.hand);
		});
	}

	/** Loads even what is loaded already; a call made after it began joins no load begun before. */
	async replay(paths: EagerPaths, tx?: Transaction): Promise<void> {
		const loader = new EagerLoader(paths, tx, 'again');
		loader.begin([this.model]);
		const loading = loader.load([this.model], this.modelClass());

		// Registered like any load, so a load it supersedes waits for it rather than loading again.
		const heads = new Set(
			[...paths.keys()].map(path => path.split('.')[0]!),
		);
		for (const head of heads) this.running.set(head, loading);
		try {
			await loading;
		} finally {
			for (const head of heads) {
				if (this.running.get(head) === loading)
					this.running.delete(head);
			}
		}

		for (const head of heads) this.forget(head);
	}

	/** Loads what `paths` records on a relation held by none here. */
	async loadMissing(paths: EagerPaths): Promise<void> {
		const missing = new Map(
			[...paths].filter(([path]) => !this.has(path.split('.')[0]!)),
		);
		if (missing.size > 0) await this.replay(missing);
	}

	/** Includes every path leading to each one, so a parent segment reloads as it was loaded. */
	recorded(paths?: readonly string[]): EagerPaths {
		if (!paths) return new Map(this.paths);

		const replay = new Map<string, EagerConstraint | undefined>();
		for (const path of paths) {
			const segments = path.split('.');
			segments.forEach((_, index) => {
				const prefix = segments.slice(0, index + 1).join('.');
				replay.set(prefix, this.paths.get(prefix));
			});
		}
		return replay;
	}

	/** Again if the relation was cleared while it loaded: the caller asked for it as it now is. */
	private async loadUntilHeld(
		path: string,
		tx?: Transaction,
	): Promise<unknown> {
		const head = path.split('.')[0]!;

		do {
			// The head by its own load: shared with anyone else loading it, and under the constraint it was loaded with.
			if (path !== head) await this.load(head, tx);

			// Each prefix under its recorded constraint, should a segment cleared meanwhile load again.
			const mine = new EagerLoader(
				this.recorded([path]),
				tx,
				'kept',
			).load([this.model], this.modelClass());
			this.running.set(head, mine);
			try {
				await mine;
			} finally {
				if (this.running.get(head) === mine) this.running.delete(head);
			}

			// Dropped for a later load's, which is waited for rather than raced.
			let later: Promise<unknown> | undefined;
			while (
				!this.related.has(head) &&
				(later = this.running.get(head)) !== undefined
			) {
				await later.catch(() => {});
			}
		} while (!this.holds(path));

		// A value read before a commit it did not see asks again in a turn; it has answered after this one.
		if (!tx)
			await LiveRegistry.of(this.modelClass().database).turn(
				async () => {},
			);
		return this.read(head);
	}

	private recordedUnder(name: string): EagerPaths {
		const replay = new Map<string, EagerConstraint | undefined>([
			[name, this.paths.get(name)],
		]);
		for (const [path, constraint] of this.paths) {
			if (path.startsWith(`${name}.`)) replay.set(path, constraint);
		}
		return replay;
	}

	/** @internal The loads on their way for `name` and beneath it are joined by no later call. */
	forget(name: string): void {
		for (const path of this.promises.keys()) {
			if (path === name || path.startsWith(`${name}.`))
				this.promises.delete(path);
		}
	}

	private modelClass(): ModelClass {
		return this.model.constructor as unknown as ModelClass;
	}
}
