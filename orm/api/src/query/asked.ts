import type { Statement } from '../database/statement';
import type { ModelClass } from '../model/types';
import type { EagerConstraint } from '../relations/relation';
import { Collection } from './collection.svelte';
import type { ModelQuery } from './model-query';

/** What a relation is loaded under: the query its constraint built, the constraint itself where that has no one class to start from, or null for none. */
type Constrained = Asked | EagerConstraint | null;

/**
 * What a query asks for, taken as it is asked: its statement, the languages and the relations to
 * load, a constraint as the query it builds then, since the state it reads may change after.
 */
export class Asked {
	private constructor(
		private readonly rowClass: object,
		/** The language it is read in; null for the main one, whichever that is. */
		private readonly language: string | null,
		private readonly generation: number,
		private readonly statement: Statement,
		private readonly relations: ReadonlyMap<string, Constrained>,
		private readonly languages: readonly string[],
	) {}

	/** Null for a query that cannot be written, which running it reports. */
	static of(query: ModelQuery<any, any>): Asked | null {
		try {
			return Asked.taken(query);
		} catch {
			return null;
		}
	}

	/** Whether both read the same rows and load the same languages and relations. */
	sameAs(other: Asked): boolean {
		return (
			other.rowClass === this.rowClass &&
			other.language === this.language &&
			other.generation === this.generation &&
			Asked.sameStatement(this.statement, other.statement) &&
			Collection.same(other.languages, this.languages) &&
			other.relations.size === this.relations.size &&
			[...this.relations].every(([path, mine]) => {
				const theirs = other.relations.get(path);
				return mine instanceof Asked && theirs instanceof Asked
					? mine.sameAs(theirs)
					: mine === theirs;
			})
		);
	}

	private static taken(query: ModelQuery<any, any>): Asked {
		const relations = new Map<string, Constrained>();
		for (const [path, constraint] of query.eager) {
			const related = Asked.classAt(query.modelClass, path);
			relations.set(
				path,
				constraint && related
					? Asked.taken(constraint(related.query()))
					: (constraint ?? null),
			);
		}
		return new Asked(
			query.languages.rowClass,
			query.builder.language?.code ?? null,
			query.generation,
			query.toStatement(),
			relations,
			query.languages.beside,
		);
	}

	/** Undefined for a polymorphic relation, whose class each row names. */
	private static classAt(
		from: ModelClass<any>,
		path: string,
	): ModelClass<any> | undefined {
		return path
			.split('.')
			.reduce<ModelClass<any> | undefined>(
				(owner, name) => owner?.$relation(name).relatedClass?.(),
				from,
			);
	}

	private static sameStatement(a: Statement, b: Statement): boolean {
		return (
			a.sql === b.sql &&
			a.params.length === b.params.length &&
			a.params.every((value, index) => {
				const other = b.params[index]!;
				if (
					value instanceof Uint8Array &&
					other instanceof Uint8Array
				) {
					return (
						value.length === other.length &&
						value.every((byte, at) => byte === other[at])
					);
				}
				return Object.is(value, other);
			})
		);
	}
}
