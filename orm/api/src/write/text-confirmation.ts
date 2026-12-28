import type { Transaction } from '../database/transaction';
import { DraftReaders } from '../model/draft-readers';
import type { Model } from '../model/model';
import type { Changes, ModelClass } from '../model/types';
import { requireTranslated } from '../translate/layout';
import { refuseVersion } from '../translate/refusals';
import { TextConfirm } from '../translate/text-confirm';
import { TextWriter } from '../translate/text-writer';
import { WriteHandlers } from './write-handlers';
import { WriteLifecycle } from './write-lifecycle';

/**
 * Says that translations of one column are right for the base text as it is now. It is no edit of
 * a text, so no mutator and no event runs, and the draft stays as it is.
 */
export class TextConfirmation<M extends Model> {
	private readonly modelClass: ModelClass<M>;

	constructor(
		private readonly model: M,
		private readonly column: string,
	) {
		this.modelClass = model.constructor as unknown as ModelClass<M>;
	}

	/** The one the model, a version of a row, holds. Where it holds none, the words of the base text become it. */
	async ofVersion(tx?: Transaction): Promise<void> {
		const { model, modelClass, column } = this;
		model.$translated(column);
		const language = modelClass.$language!;
		await this.write({ tx, oneStatement: false }, async lifecycle => {
			lifecycle.sending([model]);
			const texts = new TextWriter(modelClass, language, lifecycle.tx);
			const held = await texts.confirm(model, column);
			lifecycle.answered();
			if (!held) throw model.$goneError();

			const changes = this.changesTo(held, tx);
			model.$attributes.written({}, held, lifecycle.tx);
			model.$repin();
			if (Object.keys(changes).length > 0)
				await lifecycle.finish([{ model, changes }]);
		});
	}

	/** Those the row has, in every language. */
	async ofRow(tx?: Transaction): Promise<void> {
		const { model, modelClass, column } = this;
		refuseVersion(modelClass, column);
		const { database, table } = modelClass;
		const layout = database.languages.$requireLayout();
		const names = requireTranslated(layout, modelClass, column);
		await this.write({ tx, oneStatement: true }, async lifecycle => {
			const key = table.keyValues(model.$attributes.persistedKey());
			const { affected } = await database.run(
				new TextConfirm(
					layout,
					{ table: table.name, column, names },
					table.encode(key),
					null,
				),
				lifecycle.tx,
			);
			lifecycle.answered();
			// The row holds what it did. That it was written has its versions shown again.
			if (affected > 0) await lifecycle.finish([{ model, changes: {} }]);
		});
	}

	private write(
		how: { tx: Transaction | undefined; oneStatement: boolean },
		work: (lifecycle: WriteLifecycle<M>) => Promise<void>,
	): Promise<void> {
		const { model, modelClass } = this;
		model.$assertWritable(how.tx);
		model.$assertStored('update');
		return DraftReaders.writing(() =>
			WriteLifecycle.around(
				modelClass,
				'updated',
				{ ...how, models: [model], handlers: WriteHandlers.none },
				async lifecycle => {
					await lifecycle.start([model], []);
					await work(lifecycle);
				},
			),
		);
	}

	/** The columns that hold another value than before, which in the caller's transaction the row's other instance may know better. */
	private changesTo(
		held: Readonly<Record<string, unknown>>,
		tx: Transaction | undefined,
	): Changes<M> {
		const { model } = this;
		const { table } = this.modelClass;
		const changes: Record<string, { from: unknown; to: unknown }> = {};
		for (const [name, to] of Object.entries(held)) {
			const from = tx
				? model.$heldIn(tx, name)
				: model.$attributes.get(name);
			if (!table.column(name).same(from, to))
				changes[name] = { from, to };
		}
		return changes as Changes<M>;
	}
}
