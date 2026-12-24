import { DraftReaders } from './draft-readers';
import type { Model } from './model';
import type { ModelClass } from './types';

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
	/** By the object it stands for, so an element read twice is the same one. */
	private static readonly handed = new WeakMap<object, object>();

	/** Whether a proxy can stand for `value`, to announce its edits in place; a built-in, as a date, bytes or a `Map`, refuses its methods on one. */
	static wraps(value: object): boolean {
		const tag = Object.prototype.toString.call(value);
		return tag === '[object Object]' || tag === '[object Array]';
	}

	static of(owner: Model, value: object, column: string): object {
		const target = DraftJson.standsFor(owner, value, column) as object;
		const held = DraftJson.handed.get(target);
		if (held && DraftJson.standsFor(owner, held, column) === target)
			return held;

		// The same object before and after an edit: what shows a part of it follows the column itself.
		const seen = () => {
			owner.$signals.readEdit(column);
			DraftReaders.read(owner, column);
		};
		const noted = (): true => {
			if (owner.$attributes.isPending(column))
				owner.$attributes.edited(column);
			owner.$edited([column]);
			return true;
		};
		const proxy = new Proxy(target, {
			get(inner, key, receiver) {
				seen();
				const part = Reflect.get(inner, key, receiver);
				return part !== null &&
					typeof part === 'object' &&
					DraftJson.wraps(part)
					? DraftJson.of(owner, part, column)
					: part;
			},
			// An array's `push` sets the index and then a `length` it already has: the same value is no edit.
			set: (inner, key, assigned) => {
				const taken = DraftJson.taken(owner, assigned, column);
				const same =
					key in inner && Object.is(Reflect.get(inner, key), taken);
				return Reflect.set(inner, key, taken) && (same || noted());
			},
			has(inner, key) {
				seen();
				return Reflect.has(inner, key);
			},
			ownKeys(inner) {
				seen();
				return Reflect.ownKeys(inner);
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
		DraftJson.handed.set(target, proxy);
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

	/**
	 * `value` as it goes into that draft column: JSON in objects of its own, so an edit on either
	 * side is not the other's, but for the column's own elements, which stay the ones held.
	 */
	static taken(owner: Model, value: unknown, column: string): unknown {
		const { table } = owner.constructor as unknown as ModelClass;
		return table.column(column).isJson
			? DraftJson.copied(owner, value, column)
			: DraftJson.standsFor(owner, value, column);
	}

	private static copied(
		owner: Model,
		value: unknown,
		column: string,
	): unknown {
		const meant = DraftJson.standsFor(owner, value, column);
		if (meant === null || typeof meant !== 'object' || meant !== value)
			return meant;
		// A date, and whatever else writes itself as JSON.
		if (!DraftJson.wraps(meant) || 'toJSON' in meant)
			return JSON.parse(JSON.stringify(meant));
		if (Array.isArray(meant))
			return meant.map(inner => DraftJson.copied(owner, inner, column));
		return Object.fromEntries(
			Object.entries(meant).map(([key, inner]) => [
				key,
				DraftJson.copied(owner, inner, column),
			]),
		);
	}
}
