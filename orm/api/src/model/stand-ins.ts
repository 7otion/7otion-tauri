import { DraftReaders } from './draft-readers';
import type { Model } from './model';
import type { ModelClass } from './types';

/** What a model holds of its row. */
const HELD = [
	'$attributes',
	'$relations',
	'$versions',
	'$signals',
	'$draft',
	'$exists',
	'$standsBy',
	'$isAbandoned',
	'$generation',
	'$scope',
] as const;

/**
 * A row read before the page knew whose it is, as one read between an INSERT and its answer, gets
 * a second instance. It is made to stand for the row's own: it shows that one's values, and what
 * is called on it runs there, so whoever holds it follows the row.
 */
export class StandIns {
	/** `second` stands for `model` from now on, which takes the edits made on it and the versions loaded for it. `modelPrototype` is `Model`'s own. */
	static make(second: Model, model: Model, modelPrototype: object): void {
		const { $signals } = second;
		const shown = model.$attributes.shownSnapshot();
		model.$attributes.takeEdits(second.$attributes);
		model.$versions.takeFrom(second.$versions);
		second.$discard();
		DraftReaders.end(second);

		// With none of its own, it reads the row's from `model`, as every accessor of the class does.
		for (const name of HELD) Reflect.deleteProperty(second, name);
		Object.setPrototypeOf(second, model);
		Object.defineProperty(second, '$owner', { value: model });
		const members = Object.getOwnPropertyDescriptors(modelPrototype);
		for (const [name, { value }] of Object.entries(members)) {
			if (name === 'constructor' || typeof value !== 'function') continue;
			const method = Reflect.get(model, name) as Function;
			Object.defineProperty(second, name, { value: method.bind(model) });
		}

		model.$edited(model.$attributes.shownChangedSince(shown));
		// What read it runs again, and depends on `model` from then on.
		const { table, relations } =
			second.constructor as unknown as ModelClass;
		const columns = [...table.columns.keys()];
		$signals.gone([...columns, ...Object.keys(relations)]);
		$signals.edited(columns);
		$signals.versionsLoaded();
	}

	/** The model `given` stands for, as a draft does for its own; `given` itself for any other. */
	static owner<M extends Model>(given: M): M {
		let model: M & { readonly $owner?: M } = given;
		while (model.$owner) model = model.$owner;
		return model;
	}
}
