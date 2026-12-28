import type { Transaction } from '../database/transaction';
import { OrmError } from '../errors';
import type { Model } from '../model/model';
import type { ModelClass, ModelRef } from '../model/types';
import type { Source } from '../query/collection.svelte';
import type { ModelQuery } from '../query/model-query';
import type { Table } from '../schema/table';
import { BelongsTo } from './belongs-to';
import { KeyedRelation, type Related } from './keyed-relation';
import { onDeleteOf, type OnDelete } from './on-delete';
import type {
	AnyRelation,
	Deliver,
	EagerConstraint,
	VersionOf,
} from './relation';

export interface MorphToKeys {
	/** Column on this model naming the target's type. */
	typeColumn: string;
	/** Column on this model holding the target's key. */
	keyColumn: string;
	/** Which model each type value names. */
	types: Readonly<Record<string, Related<ModelRef<any>>>>;
	onDelete?: OnDelete;
}

/** For the rows of one type, a `belongsTo` of that type's model. */
export class MorphTo<R extends Model = Model> implements AnyRelation {
	readonly onDelete: OnDelete | null;
	private readonly byType = new Map<string, BelongsTo<R>>();

	constructor(
		private readonly parentClass: ModelRef<any>,
		private readonly keys: MorphToKeys,
	) {
		this.onDelete = onDeleteOf(keys.onDelete, parentClass.name);
	}

	between(versionClass: ModelClass<any>, versionOf: VersionOf): MorphTo<R> {
		const types = Object.keys(this.keys.types).map(type => [
			type,
			() => versionOf(this.target(type)),
		]);
		return new MorphTo(versionClass, {
			...this.keys,
			types: Object.fromEntries(types),
		});
	}

	get typeColumn(): string {
		return this.keys.typeColumn;
	}

	get keyColumn(): string {
		return this.keys.keyColumn;
	}

	typesOf(table: Table): string[] {
		return Object.keys(this.keys.types).filter(type =>
			this.target(type).table.isSameAs(table),
		);
	}

	ownerColumns(): readonly string[] {
		return [this.keys.keyColumn, this.keys.typeColumn];
	}

	/** A type or key that is unset, unmapped, or matches no row gives null. */
	async eagerLoad(
		parents: readonly Model[],
		name: string,
		deliver: Deliver,
		constraint?: EagerConstraint,
		tx?: Transaction,
	): Promise<void> {
		// Taken once: a type assigned while the load runs must not change who gets the row.
		const aimed = new Map<BelongsTo<R>, Model[]>();
		const unmapped = new Set<string>();
		for (const parent of parents) {
			const relation = this.relationOf(parent);
			if (!relation) {
				if (this.isAimed(parent)) unmapped.add(this.typeOf(parent)!);
				deliver(parent, null);
				continue;
			}
			const same = aimed.get(relation);
			if (same) same.push(parent);
			else aimed.set(relation, [parent]);
		}
		for (const type of unmapped) {
			console.warn(
				`[orm] No model is mapped for ${this.keys.typeColumn} = ${JSON.stringify(type)}.`,
			);
		}

		for (const [relation, same] of aimed)
			await relation.eagerLoad(same, name, deliver, constraint, tx);
	}

	asked(
		parents: readonly Model[],
		name: string,
		constraint?: EagerConstraint,
	): ModelQuery<any>[] {
		const aimed = new Set(parents.map(parent => this.relationOf(parent)));
		return [...aimed].flatMap(
			relation => relation?.asked(parents, name, constraint) ?? [],
		);
	}

	sourceFor(
		parent: Model,
		name: string,
		constraint?: EagerConstraint,
	): Source<R> | undefined {
		return this.relationOf(parent)?.sourceFor(parent, name, constraint);
	}

	version(
		parent: Model,
		name: string,
		constraint?: EagerConstraint,
	): number | undefined {
		return this.relationOf(parent)?.version(parent, name, constraint);
	}

	fromMap(parent: Model, constraint?: EagerConstraint): R | null | undefined {
		const relation = this.relationOf(parent);
		return relation ? relation.fromMap(parent, constraint) : null;
	}

	private isAimed(parent: Model): boolean {
		const { keyColumn } = this.keys;
		const key = parent.$attributes.get(keyColumn);
		return (
			this.typeOf(parent) !== null &&
			this.parentClass.table.signature([keyColumn], [key]) !== null
		);
	}

	private relationOf(parent: Model): BelongsTo<R> | undefined {
		const stored = this.typeOf(parent);
		const type = stored === null ? undefined : this.typeNamed(stored);
		if (type === undefined) return undefined;

		let relation = this.byType.get(type);
		if (!relation) {
			relation = new BelongsTo<R>(
				this.parentClass,
				this.keys.types[type]!,
				{
					foreignKey: this.keys.keyColumn,
					ownerKey: MorphTo.keyColumnOf(this.target(type)),
				},
			);
			this.byType.set(type, relation);
		}
		return relation;
	}

	private typeOf(parent: Model): string | null {
		const type = parent.$attributes.get(this.keys.typeColumn);
		return type === null || type === undefined || type === ''
			? null
			: String(type);
	}

	private target(type: string): ModelClass<any> {
		return KeyedRelation.resolve(this.keys.types[type]!) as ModelClass<any>;
	}

	/** Folds case where the type column is `nocase()`. */
	private typeNamed(stored: string): string | undefined {
		if (Object.hasOwn(this.keys.types, stored)) return stored;

		const { typeColumn } = this.keys;
		const table = this.parentClass.table;
		const signature = table.storedSignature([typeColumn], [stored]);
		return Object.keys(this.keys.types).find(
			type => table.storedSignature([typeColumn], [type]) === signature,
		);
	}

	static keyColumnOf(target: ModelClass<any>): string {
		const { primaryKey } = target.table;
		if (primaryKey.isComposite) {
			throw new OrmError(
				`[orm] ${target.name} has a composite key, which one key column cannot point at.`,
			);
		}
		return primaryKey.columns[0]!;
	}
}
