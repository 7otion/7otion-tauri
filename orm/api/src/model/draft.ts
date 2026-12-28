import { DraftJson } from './draft-json';
import { DraftReaders } from './draft-readers';
import type { Model } from './model';
import { StandIns } from './stand-ins';
import type { ModelClass, ModelRef } from './types';

/** Members a draft answers for itself; every other method of `Model` runs on the owner. */
const OWN = new Set([
	'constructor',
	'draft',
	'model',
	'fill',
	'toObject',
	'toJSON',
	'discard',
]);

/**
 * A model's one draft: the same accessors and methods as the model, over the pending
 * values. Built once per class, on a prototype that inherits the model class's.
 */
export class Drafts {
	private static readonly prototypes = new WeakMap<object, object>();

	/** The draft of `model`, made on first use and kept on it. `modelPrototype` is `Model`'s own, whose methods the draft forwards. */
	static of<M extends Model>(model: M, modelPrototype: object): M {
		const held = model.$draft;
		if (held) return held as M;

		const draft = Object.create(
			Drafts.prototypeFor(
				model.constructor as ModelClass,
				modelPrototype,
			),
			{ $owner: { value: model } },
		) as M;
		model.$draft = draft;
		return draft;
	}

	/** The models given to a write, a draft standing for its model, each once. */
	static models<M extends Model>(given: readonly M[]): M[] {
		return [...new Set(given.map(value => StandIns.owner(value)))];
	}

	/**
	 * What `patch` becomes through the mutators, staged off the draft: a mutator reads and sets
	 * columns on a stand-in that shows the draft, and the draft itself is left as it is.
	 */
	static staged(
		model: Model,
		patch: Readonly<Record<string, unknown>>,
	): Record<string, unknown> {
		const draft = model.draft();
		const { table, mutators } = model.constructor as ModelRef<any>;
		const staged: Record<string, unknown> = {};
		/** Objects a mutator was shown, which it may edit in place. */
		const copies = new Map<string, unknown>();
		const stand = new Proxy(draft, {
			get: (target, key) => {
				if (typeof key !== 'string')
					return Reflect.get(target, key, target);
				if (key in staged) return staged[key];
				if (table.has(key) && table.isEditedInPlace(key)) {
					const shown = model.$attributes.draftValue(key);
					if (shown !== null && typeof shown === 'object') {
						staged[key] = table.column(key).snapshot(shown);
						copies.set(key, staged[key]);
						return staged[key];
					}
				}
				return Reflect.get(target, key, target);
			},
			set: (target, key, value) => {
				if (typeof key !== 'string' || !table.has(key))
					return Reflect.set(target, key, value, target);
				staged[key] = model.$attributes.assignable(key, value);
				return true;
			},
		});

		for (const [column, given] of Object.entries(patch)) {
			if (given === undefined) continue;
			const value = table.has(column)
				? table.column(column).accept(given)
				: given;
			const mutator = mutators?.[column] as
				((value: unknown, draft: Model) => unknown) | undefined;
			const mutated =
				mutator && table.isForMutator(value)
					? mutator(value, stand)
					: value;
			staged[column] = model.$attributes.assignable(column, mutated);
		}
		for (const [column, copy] of copies) {
			const unchanged =
				staged[column] === copy &&
				table
					.column(column)
					.storesAs(copy, model.$attributes.draftValue(column));
			if (unchanged) delete staged[column];
		}
		return staged;
	}

	private static prototypeFor(
		modelClass: ModelClass,
		modelPrototype: object,
	): object {
		let prototype = Drafts.prototypes.get(modelClass);
		if (!prototype) {
			prototype = Drafts.build(modelClass, modelPrototype);
			Drafts.prototypes.set(modelClass, prototype);
		}
		return prototype;
	}

	private static build(
		modelClass: ModelClass,
		modelPrototype: object,
	): object {
		const prototype = Object.create(modelClass.prototype);
		const { table } = modelClass;

		for (const [column, type] of table.columns) {
			const isEditedInPlace = table.isEditedInPlace(column);
			Object.defineProperty(prototype, column, {
				configurable: true,
				get(this: DraftWithOwner) {
					const owner = this.$owner;
					owner.$assertReadable();
					owner.$signals.readEdit(column);
					DraftReaders.read(owner, column);
					const value = owner.$attributes.draftValue(column);
					if (
						!isEditedInPlace ||
						value === null ||
						typeof value !== 'object'
					)
						return value;
					const copy = owner.$attributes.pendingCopy(column);
					return DraftJson.wraps(copy)
						? DraftJson.of(owner, copy, column)
						: copy;
				},
				set(this: DraftWithOwner, given: unknown) {
					const owner = this.$owner;
					let value = type.accept(given);
					const mutator = (owner.constructor as ModelRef<any>)
						.mutators?.[column] as
						((value: unknown, model: Model) => unknown) | undefined;

					if (
						mutator &&
						table.isForMutator(value) &&
						!Drafts.mutating.has(owner)
					) {
						Drafts.mutating.add(owner);
						try {
							value = mutator(value, this);
						} finally {
							Drafts.mutating.delete(owner);
						}
					}
					// Read after the mutator, whose own assignments announce themselves.
					const before = owner.$attributes.draftValue(column);
					owner.$attributes.assign(
						column,
						DraftJson.taken(owner, value, column),
					);
					const shown = owner.$attributes.draftValue(column);
					owner.$edited(type.storesAs(shown, before) ? [] : [column]);
				},
			});
		}

		// The owner's internals, so a relation accessor or a method inherited from the class finds them.
		for (const name of [
			'$attributes',
			'$relations',
			'$signals',
			'$exists',
			'$generation',
			'$scope',
		]) {
			Object.defineProperty(prototype, name, {
				configurable: true,
				get(this: DraftWithOwner) {
					return (this.$owner as unknown as Record<string, unknown>)[
						name
					];
				},
			});
		}

		Object.defineProperties(prototype, {
			model: {
				value: function (this: DraftWithOwner) {
					return this.$owner;
				},
			},
			draft: {
				value: function (this: DraftWithOwner) {
					return this;
				},
			},
			toObject: {
				value: function (this: DraftWithOwner) {
					this.$owner.$signals.readRow();
					this.$owner.$signals.readEdits();
					return this.$owner.$attributes.draftValues();
				},
			},
		});

		// Everything else `Model` offers runs on the owner: a write must take the model, not its draft.
		for (const name of Object.getOwnPropertyNames(modelPrototype)) {
			if (OWN.has(name)) continue;
			const member = Object.getOwnPropertyDescriptor(
				modelPrototype,
				name,
			)!;
			if (typeof member.value === 'function') {
				Object.defineProperty(prototype, name, {
					configurable: true,
					value: function (this: DraftWithOwner, ...args: unknown[]) {
						return (
							this.$owner as unknown as Record<
								string,
								(...a: unknown[]) => unknown
							>
						)[name]!(...args);
					},
				});
			} else if (member.get) {
				Object.defineProperty(prototype, name, {
					configurable: true,
					get(this: DraftWithOwner) {
						return (
							this.$owner as unknown as Record<string, unknown>
						)[name];
					},
				});
			}
		}
		return prototype;
	}

	/** Owners whose mutator is running: a column assigned on the draft inside it is set as given. */
	private static readonly mutating = new WeakSet<object>();
}

interface DraftWithOwner extends Model {
	readonly $owner: Model;
}
