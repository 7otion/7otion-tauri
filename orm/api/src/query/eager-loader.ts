import type { Transaction } from '../database/transaction';
import { OrmError } from '../errors';
import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import type { AnyRelation, EagerConstraint } from '../relations/relation';
import { Collection } from './collection.svelte';
import type { ModelQuery } from './model-query';

export type EagerPaths = ReadonlyMap<string, EagerConstraint | undefined>;

/**
 * What becomes of a relation a row holds already: read `anew` as the paths ask, `kept`, or read
 * `again` under the constraint that row loaded it with.
 */
export type HeldRelations = 'anew' | 'kept' | 'again';

export class EagerLoader {
	/** For each path walked, the models its relation was loaded on here. */
	private readonly loaded = new Map<string, ReadonlySet<Model>>();

	/** Taken once per model and relation; what a load delivers is dropped once the relation has moved on. */
	private readonly taken = new WeakMap<Model, Map<string, number>>();

	constructor(
		private readonly paths: EagerPaths,
		private readonly tx?: Transaction,
		private readonly held: HeldRelations = 'anew',
		/** For rows read again, whose constraints were found to name languages of the file. */
		private readonly isFollowed = false,
	) {}

	/** Takes the tokens of every path's first segment now, ahead of the load itself. */
	begin(models: readonly Model[]): void {
		for (const path of this.paths.keys()) {
			for (const model of models) {
				this.tokenOf(model, path.split('.')[0]!);
			}
		}
	}

	async load(
		models: readonly Model[],
		modelClass: ModelClass<any>,
	): Promise<void> {
		if (models.length === 0) return;

		// Walked whole first, so a path that cannot be loaded leaves nothing half loaded or recorded.
		for (const path of this.paths.keys()) {
			EagerLoader.assertPath(modelClass, path);
		}
		for (const path of this.paths.keys()) {
			await this.loadPath(models, modelClass, path, '');
		}
	}

	/** `walked` is the path already loaded, with its trailing dot. */
	private async loadPath(
		models: readonly Model[],
		owner: ModelClass<any>,
		path: string,
		walked: string,
	): Promise<void> {
		const [name, ...rest] = path.split('.') as [string, ...string[]];
		const relation = owner.relations[name]!;

		const here = walked + name;
		if (!this.loaded.has(here)) {
			const parents =
				this.held === 'kept'
					? models.filter(model => !model.$relations.holds(name))
					: models;
			this.loaded.set(here, new Set(parents));
			// Parents read before `Model.connect()` switched files would be given rows of the file now open.
			for (const parent of parents) parent.$assertCurrent();
			EagerLoader.assertKeysRead(parents, owner, relation, here);
			for (const query of this.asking(parents, relation, here))
				await query.languages.ask(this.tx);

			for (const [asked, same] of this.byConstraint(
				parents,
				name,
				here,
			)) {
				const constraint = this.selecting(asked, here, relation);
				let waiting: readonly Model[] = same;
				while (waiting.length > 0) {
					waiting = await this.loadOnto(
						waiting,
						relation,
						name,
						constraint,
					);
				}
			}
		}

		// Recorded on each model the path reached, so a reload of any of them replays it, constraint included.
		const loadedOn = this.loaded.get(here)!;
		for (const model of models) {
			const { paths } = model.$relations;
			const stands = this.held === 'again' || !loadedOn.has(model);
			if (stands && paths.has(path)) continue;
			paths.set(path, this.paths.get(walked + path));
		}

		if (rest.length === 0) return;

		// One related instance may hang off several parents.
		const related = [
			...new Set(
				models.flatMap(model =>
					Collection.modelsIn(model.$relations.held(name)),
				),
			),
		];
		if (related.length === 0) return;

		await this.loadPath(
			related,
			relation.relatedClass!(),
			rest.join('.'),
			`${here}.`,
		);
	}

	/** The queries that load the relation with a constraint naming a language, which the file is yet to be asked for. */
	private asking(
		parents: readonly Model[],
		relation: AnyRelation,
		here: string,
	): ModelQuery<any>[] {
		const constraint = this.paths.get(here);
		if (!constraint || this.held !== 'anew' || this.isFollowed) return [];
		return relation
			.asked(parents, here, constraint)
			.filter(query => query.languages.areUnasked);
	}

	private byConstraint(
		parents: readonly Model[],
		name: string,
		here: string,
	): Map<EagerConstraint | undefined, readonly Model[]> {
		const asked = this.paths.get(here);
		if (this.held !== 'again') return new Map([[asked, parents]]);

		const groups = new Map<EagerConstraint | undefined, Model[]>();
		for (const parent of parents) {
			const { paths } = parent.$relations;
			const own = paths.has(name) ? paths.get(name) : asked;
			const same = groups.get(own);
			if (same) same.push(parent);
			else groups.set(own, [parent]);
		}
		return groups;
	}

	/** Loads `name` on `parents`; returns those it is to be loaded on again: given another key while it was read, or cleared of it. */
	private async loadOnto(
		parents: readonly Model[],
		relation: AnyRelation,
		name: string,
		constraint: EagerConstraint | undefined,
	): Promise<Model[]> {
		const tokens = new Map(
			parents.map(parent => [parent, this.tokenOf(parent, name)]),
		);
		const keys = new Map(
			parents.map(parent => [
				parent,
				EagerLoader.keyOf(parent, relation),
			]),
		);
		const again: Model[] = [];
		// Taken before the read: a commit put right before the rows are delivered is asked again for.
		const seen = new Map(
			parents.map(parent => [
				parent,
				relation.version(parent, name, constraint),
			]),
		);
		await relation.eagerLoad(
			parents,
			name,
			(parent, value) => {
				if (EagerLoader.keyOf(parent, relation) !== keys.get(parent)) {
					again.push(parent);
					return;
				}
				const source = relation.sourceFor(parent, name, constraint);
				parent.$relations.deliver(
					name,
					value,
					tokens.get(parent)!,
					this.tx,
					source && { ...source, seen: seen.get(parent) },
				);
				parent.$relations.followKeyBack(name, this.tx);
				if (!parent.$relations.has(name)) {
					this.taken.get(parent)!.delete(name);
					again.push(parent);
				}
			},
			constraint,
			this.tx,
		);
		return again;
	}

	/** The committed values `relation` finds `parent`'s rows by, as text to compare. */
	private static keyOf(parent: Model, relation: AnyRelation): string | null {
		const { table } = parent.constructor as ModelClass;
		const columns = relation.ownerColumns();
		return table.signature(
			columns,
			columns.map(column => parent.$attributes.get(column)),
		);
	}

	/** `constraint`, which also selects the columns the paths beneath `here` are keyed off. */
	private selecting(
		constraint: EagerConstraint | undefined,
		here: string,
		relation: AnyRelation,
	): EagerConstraint | undefined {
		if (!constraint || !relation.relatedClass) return constraint;

		const related = relation.relatedClass();
		const beneath = new Set<string>();
		for (const path of this.paths.keys()) {
			if (!path.startsWith(`${here}.`)) continue;
			const next = path.slice(here.length + 1).split('.')[0]!;
			for (const column of related.relations[next]!.ownerColumns()) {
				beneath.add(column);
			}
		}
		if (beneath.size === 0) return constraint;

		// Anything but a query goes on as it came, for forLoad to refuse.
		return query => {
			const shaped = constraint(query) as
				ModelQuery<any, any> | undefined;
			return typeof shaped?.including === 'function'
				? shaped.including([...beneath])
				: shaped!;
		};
	}

	private tokenOf(model: Model, name: string): number {
		const tokens = this.taken.get(model) ?? new Map<string, number>();
		this.taken.set(model, tokens);

		let token = tokens.get(name);
		if (token === undefined) {
			token = model.$relations.startLoad(name, this.tx);
			tokens.set(name, token);
		}
		return token;
	}

	private static assertPath(modelClass: ModelClass<any>, path: string): void {
		let owner = modelClass;
		const segments = path.split('.');

		segments.forEach((name, index) => {
			if (!Object.hasOwn(owner.relations, name)) {
				throw new OrmError(
					`[orm] ${owner.name} declares no relation named '${name}'.`,
				);
			}
			if (index === segments.length - 1) return;

			const relation = owner.relations[name]!;
			if (!relation.relatedClass) {
				const here = segments.slice(0, index + 1).join('.');
				throw new OrmError(
					`[orm] '${name}' is polymorphic, so '${here}.${segments.slice(index + 1).join('.')}' cannot be ` +
						`loaded through it. Load '${name}', then load the rest on each target.`,
				);
			}
			owner = relation.relatedClass();
		});
	}

	private static assertKeysRead(
		parents: readonly Model[],
		owner: ModelClass<any>,
		relation: AnyRelation,
		path: string,
	): void {
		for (const parent of parents) {
			if (!parent.$exists) continue;
			const missing = relation
				.ownerColumns()
				.filter(column => parent.$attributes.get(column) === undefined);
			if (missing.length === 0) continue;

			throw new OrmError(
				`[orm] ${owner.name} rows were selected without ${missing.join(', ')}, ` +
					`which '${path}' is keyed on. Select those columns too.`,
			);
		}
	}
}
