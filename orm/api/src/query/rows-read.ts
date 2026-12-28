import type { Transaction } from '../database/transaction';
import type { ModelClass } from '../model/types';
import type { LanguageSource } from '../translate/language-source';
import type { Decider } from './collection.svelte';

/** Rows of a model that a query reads beside its own, in the language it reads them in. */
export class RowsRead implements Decider {
	constructor(
		private readonly model: ModelClass<any>,
		readonly columns: readonly string[] | null,
		/** Null for that of the query around, if any. */
		private readonly language: LanguageSource | null,
	) {}

	get modelClass(): ModelClass<any> {
		return this.language?.classFor(this.model) ?? this.model;
	}

	get asksLanguage(): boolean {
		return this.language !== null && !this.language.isFound;
	}

	/** Refuses a language the file has not, and a model that has no versions in it. */
	async assertAskable(tx?: Transaction): Promise<void> {
		await this.language?.assertFound(tx);
		this.language?.classFor(this.model);
	}

	in(language: LanguageSource): RowsRead {
		return this.language
			? this
			: new RowsRead(this.model, this.columns, language);
	}
}
