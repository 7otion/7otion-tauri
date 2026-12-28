import type { Database } from '../database/database';
import { OrmError } from '../errors';
import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import type { AnyRelation, VersionOf } from '../relations/relation';
import { LanguageSource } from './language-source';
import { VersionTable } from './version-table';

/**
 * The versions of models in a database's languages. Each is a class of its own that extends the
 * model's and reads its rows in that language, made when it is first asked for.
 */
export class VersionClasses {
	private static readonly ofDatabase = new WeakMap<
		Database,
		VersionClasses
	>();

	/** By the name of their table, in lower case. */
	private readonly made = new Map<string, ModelClass<any>[]>();
	/** By table as well, how often rows of it, or their texts, were told to have changed. */
	private readonly changes = new Map<string, number>();

	private constructor(private readonly database: Database) {}

	static of(database: Database): VersionClasses {
		let classes = VersionClasses.ofDatabase.get(database);
		if (!classes) {
			classes = new VersionClasses(database);
			VersionClasses.ofDatabase.set(database, classes);
		}
		return classes;
	}

	/** The class whose instances are `modelClass`'s rows in `language`: its own for the main one. */
	classFor<M extends Model>(
		modelClass: ModelClass<M>,
		language: string,
	): ModelClass<M> {
		VersionClasses.assertNoVersion(modelClass);
		if (language === this.database.languages.main) return modelClass;
		VersionClasses.assertNoView(modelClass);

		const { name } = modelClass.table;
		const made = this.over(name);
		const known = made.find(
			versionClass =>
				Object.getPrototypeOf(versionClass) === modelClass &&
				versionClass.$language!.code === language,
		);
		if (known) return known as ModelClass<M>;

		const versionClass = this.make(modelClass, language);
		this.made.set(name.toLowerCase(), [...made, versionClass]);
		return versionClass;
	}

	get isEmpty(): boolean {
		return this.made.size === 0;
	}

	all(): ModelClass<any>[] {
		return [...this.made.values()].flat();
	}

	/** Those of the models of `table`. */
	over(table: string): readonly ModelClass<any>[] {
		return this.made.get(table.toLowerCase()) ?? [];
	}

	/** Rows of `table`, or their texts, have changed: what a read under way brings may be from before. */
	changed(table: string): void {
		this.changes.set(table.toLowerCase(), this.changesOf(table) + 1);
	}

	changesOf(table: string): number {
		return this.changes.get(table.toLowerCase()) ?? 0;
	}

	private make<M extends Model>(
		modelClass: ModelClass<M>,
		language: string,
	): ModelClass<M> {
		const layout = this.database.languages.$requireLayout();
		const name = `${modelClass.name} (${language})`;
		const source = new LanguageSource(this.database, language, true);
		const versionClass = class extends (modelClass as unknown as ModelClass) {};
		Object.defineProperties(versionClass, {
			name: { value: name },
			table: {
				value: new VersionTable(
					modelClass.table.definition,
					name,
					layout,
				),
			},
			$language: { value: source },
			query: { value: () => modelClass.query().readIn(source) },
			relations: {
				value: VersionClasses.relationsOf(
					modelClass,
					versionClass,
					related => this.classFor(related, language),
				),
			},
		});
		return versionClass as unknown as ModelClass<M>;
	}

	/** The relations of `modelClass`, between the versions of its models. */
	private static relationsOf(
		modelClass: ModelClass<any>,
		versionClass: ModelClass<any>,
		versionOf: VersionOf,
	): Record<string, AnyRelation> {
		return Object.fromEntries(
			Object.entries(modelClass.relations).map(([name, relation]) => [
				name,
				relation.between(versionClass, versionOf),
			]),
		);
	}

	private static assertNoVersion({ name, $language }: ModelClass<any>): void {
		if (!$language) return;
		throw new OrmError(
			`[orm] ${name} is a row in one language already. Load the others on the row itself.`,
		);
	}

	private static assertNoView({ name, table }: ModelClass<any>): void {
		if (!table.isView) return;
		throw new OrmError(
			`[orm] ${name} is read from a view, which has no versions in other languages. Load the ` +
				'languages of the rows the view reads.',
		);
	}
}
