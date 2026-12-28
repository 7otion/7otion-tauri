import type { Database } from '../database/database';
import type { Transaction } from '../database/transaction';
import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import type { SqlWriter } from '../sql/sql-writer';
import { translatedTable, type TranslationLayout } from './layout';
import { VersionClasses } from './version-classes';

/** A language rows are read in. An open file says which classes and tables that means, so it is asked as a query runs. */
export class LanguageSource {
	constructor(
		readonly database: Database,
		readonly code: string,
		/** Whether the file was found to have it. */
		readonly isFound = false,
	) {}

	get layout(): TranslationLayout {
		return this.database.languages.$requireLayout();
	}

	/** Opens the file, and refuses a language it has not, as `tx` leaves them when given. */
	async assertFound(tx?: Transaction): Promise<void> {
		if (!this.isFound)
			await this.database.languages.$assertAll([this.code], tx);
	}

	/** The class whose instances are `modelClass`'s rows in the language: its own for the main one. */
	classFor<M extends Model>(modelClass: ModelClass<M>): ModelClass<M> {
		return VersionClasses.of(this.database).classFor(modelClass, this.code);
	}

	/** What `table` is read from in a FROM or a JOIN: its rows in the language, under its own name, or itself where that is what it holds. */
	write(table: string, writer: SqlWriter): string {
		const name = writer.identifier(table);
		const { layout } = this;
		const translated = translatedTable(layout, table);
		if (!translated || this.code === this.database.languages.main)
			return name;

		const view = writer.identifier(translated.versions);
		const language = writer.identifier(layout.columns.language);
		return `(SELECT * FROM ${view} WHERE ${language} = ${writer.bind(this.code)}) AS ${name}`;
	}
}
