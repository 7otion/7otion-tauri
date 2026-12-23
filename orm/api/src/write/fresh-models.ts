import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';

/** The new models a write makes itself, which nobody else holds until it answers. */
export class FreshModels<M extends Model> {
	private readonly models: M[] = [];

	private constructor(private readonly modelClass: ModelClass<M>) {}

	/** Runs `work` on the models it makes. What did not go in has no one to save it later, so its values are no unsaved edits. */
	static async around<M extends Model, T>(
		modelClass: ModelClass<M>,
		work: (fresh: FreshModels<M>) => Promise<T>,
	): Promise<T> {
		const fresh = new FreshModels(modelClass);
		try {
			return await work(fresh);
		} finally {
			for (const model of fresh.models)
				if (!model.$exists) model.$abandon();
		}
	}

	make(): M {
		const model = new this.modelClass();
		this.models.push(model);
		return model;
	}
}
