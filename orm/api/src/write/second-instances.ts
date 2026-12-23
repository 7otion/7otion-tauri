import { Clock } from '../database/clock';
import { Unawaited, type AfterCommitFailure } from '../errors';
import { IdentityMap } from '../model/identity-map';
import type { Model } from '../model/model';
import { StandIns } from '../model/stand-ins';
import type { ModelClass } from '../model/types';
import type { EagerPaths } from '../query/eager-loader';
import { LiveRegistry, type Entry } from '../query/live';

/**
 * The second instances of the rows a commit wrote, which a read beside the write made before the
 * page knew whose they were. Each stands for the row's own from then on.
 */
export class SecondInstances {
	/** Tells the lists that hold one to take the row's own in its place. */
	readonly strays: Entry[] = [];
	private readonly united: { model: Model; paths: EagerPaths }[] = [];

	/** `second` stands for `model`, whose row `entry` tells of. */
	unite(entry: Entry, model: Model, second: Model): void {
		// The instance of the first of two writes that took the key stands for the second's already.
		if (StandIns.owner(second) !== second) return;
		this.united.push({ model, paths: second.$relations.recorded() });
		const shown = model.$attributes.shownSnapshot();
		model.$attributes.takeNewer(
			second.$attributes,
			new Set(Object.keys(entry.changes)),
			entry.at,
		);
		model.$edited(model.$attributes.shownChangedSince(shown));
		IdentityMap.holding(second).forget(
			second,
			second.$attributes.persistedKeySignature(),
		);
		second.$standFor(model);
		this.strays.push({
			...entry,
			model: second,
			kind: 'deleted',
			changes: {},
			isStray: true,
		});
	}

	/** Unites `model` with `second` where no commit tells of it, and has the lists follow. */
	static async settle(model: Model, second: Model): Promise<void> {
		const { database, table } = model.constructor as ModelClass;
		const values = model.$attributes.all();
		const entry: Entry = {
			model,
			kind: 'updated',
			changes: Object.fromEntries(
				[...table.columns.keys()].map(name => [
					name,
					{ from: values[name], to: values[name] },
				]),
			),
			key: model.$attributes.persistedKeySignature(),
			at: Clock.now(),
		};
		const seconds = new SecondInstances();
		seconds.unite(entry, model, second);
		const registry = LiveRegistry.of(database);
		await registry.commit(async () => {
			const failures = await seconds.loadRelations();
			for (const { error } of failures) Unawaited.hand(error);
			for (const error of await registry.reconcile(
				[entry, ...seconds.strays],
				0,
			))
				Unawaited.hand(error);
		});
	}

	/** Loads the relations a second instance had loaded on the one it stands for. */
	async loadRelations(): Promise<AfterCommitFailure[]> {
		const failures: AfterCommitFailure[] = [];
		for (const { model, paths } of this.united) {
			if (!model.$exists) continue;
			try {
				await model.$relations.loadMissing(paths);
			} catch (error) {
				failures.push({ source: 'loaded relations', error });
			}
		}
		return failures;
	}
}
