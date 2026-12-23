import type { Model } from './model';

/** What a proxy handed out by a draft stands for. */
interface Source {
	owner: Model;
	column: string;
	target: object;
}

/**
 * The objects inside a draft's JSON, or a custom codec's value, as a draft hands them out to edit
 * in place: a write however deep (`draft.settings.tags.push('x')`) is seen and announced as the column's.
 */
export class DraftJson {
	/** By the proxy handed out. */
	private static readonly sources = new WeakMap<object, Source>();
	/** Objects the app put inside a draft's value, which it may hold on to. */
	private static readonly given = new WeakSet<object>();

	/** Whether a proxy can stand for `value`, to announce its edits in place; a built-in, as a date, bytes or a `Map`, refuses its methods on one. */
	static wraps(value: object): boolean {
		const tag = Object.prototype.toString.call(value);
		return tag === '[object Object]' || tag === '[object Array]';
	}

	static of(owner: Model, value: object, column: string): object {
		const target = DraftJson.standsFor(owner, value, column) as object;
		const noted = (): true => {
			if (owner.$attributes.isPending(column))
				owner.$attributes.edited(column);
			owner.$edited([column]);
			return true;
		};
		const proxy = new Proxy(target, {
			get(inner, key, receiver) {
				const value = Reflect.get(inner, key, receiver);
				return value !== null &&
					typeof value === 'object' &&
					DraftJson.wraps(value)
					? DraftJson.of(owner, value, column)
					: value;
			},
			// An array's `push` sets the index and then a `length` it already has: the same value is no edit.
			set: (inner, key, value) => {
				const taken = DraftJson.taken(owner, value, column);
				const same =
					key in inner && Object.is(Reflect.get(inner, key), taken);
				return Reflect.set(inner, key, taken) && (same || noted());
			},
			deleteProperty: (inner, key) =>
				Reflect.deleteProperty(inner, key) && noted(),
			defineProperty: (inner, key, descriptor) =>
				Reflect.defineProperty(
					inner,
					key,
					'value' in descriptor
						? {
								...descriptor,
								value: DraftJson.taken(
									owner,
									descriptor.value,
									column,
								),
							}
						: descriptor,
				) && noted(),
		});
		DraftJson.sources.set(proxy, { owner, column, target });
		return proxy;
	}

	/** What `value` is inside that draft column when it is one of its own proxies; any other value itself. */
	static standsFor(owner: Model, value: unknown, column: string): unknown {
		if (value === null || typeof value !== 'object') return value;
		const source = DraftJson.sources.get(value);
		return source?.owner === owner && source.column === column
			? source.target
			: value;
	}

	/** Whether an edit somewhere in `value` would be refused: a part of it was read from a model, or frozen by the app. */
	static holdsFrozen(value: unknown, seen = new Set<object>()): boolean {
		if (value === null || typeof value !== 'object') return false;
		if (seen.has(value) || DraftJson.sources.has(value)) return false;
		seen.add(value);
		return (
			Object.isFrozen(value) ||
			Object.values(value).some(inner =>
				DraftJson.holdsFrozen(inner, seen),
			)
		);
	}

	/** Puts copies, out of `stored`, in place of the objects in `value` the app gave: once saved, what it does with them is no edit. */
	static release(value: object, stored: unknown): void {
		const kept = value as Record<string, unknown>;
		const read = stored as Readonly<Record<string, unknown>>;
		for (const [key, inner] of Object.entries(kept)) {
			if (inner === null || typeof inner !== 'object') continue;
			if (DraftJson.given.has(inner))
				kept[key] = structuredClone(read[key]);
			else DraftJson.release(inner, read[key]);
		}
	}

	/** `value` as it goes inside the draft: one it can edit in place. */
	private static taken(
		owner: Model,
		value: unknown,
		column: string,
	): unknown {
		const meant = DraftJson.standsFor(owner, value, column);
		if (meant === null || typeof meant !== 'object' || meant !== value)
			return meant;
		if (DraftJson.holdsFrozen(meant))
			return JSON.parse(JSON.stringify(meant));
		DraftJson.given.add(meant);
		return meant;
	}
}
