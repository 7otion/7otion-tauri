import type { StatementSource, Value } from '../database/statement';
import type { Transaction } from '../database/transaction';
import { DatabaseError } from '../errors';
import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import { rowsByKey } from '../query/rows-by-key';
import { DeleteBuilder } from '../sql/delete';
import type { Values } from '../sql/insert';
import type { Answered } from '../write/model-update';
import type { LanguageSource } from './language-source';
import { translatedTable, type TranslatedColumn } from './layout';
import { TextConfirm } from './text-confirm';
import { TextUpsert } from './text-upsert';

/** The texts to write of one version, by column, encoded: null for one to take away. */
export interface WrittenTexts<M> {
	model: M;
	key: readonly Value[];
	set: Values;
}

/**
 * Writes the texts of versions, then reads what the versions show: a trigger changes that only
 * once the write of a text has answered.
 */
export class TextWriter<M extends Model> {
	private readonly columns: Readonly<Record<string, TranslatedColumn>>;

	constructor(
		private readonly modelClass: ModelClass<M>,
		private readonly language: LanguageSource,
		private readonly tx: Transaction | undefined,
	) {
		const { name } = modelClass.table;
		this.columns = translatedTable(language.layout, name)?.columns ?? {};
	}

	async write(rows: readonly WrittenTexts<M>[]): Promise<Answered<M>> {
		const keys = rows.map(({ model }) => model.$attributes.persistedKey());
		for (const { key, set } of rows) {
			for (const [column, text] of Object.entries(set))
				await this.send(key, column, text);
		}
		return this.answer(rows, keys);
	}

	/** Says the translation of `column` is right for the base text of now. What `model` holds of it then; undefined where the row is gone. */
	async confirm(
		model: M,
		column: string,
	): Promise<Record<string, unknown> | undefined> {
		const { layout, code } = this.language;
		const { table } = this.modelClass;
		const key = model.$attributes.persistedKey();
		const names = this.columns[column]!;
		await this.run(
			new TextConfirm(
				layout,
				{ table: table.name, column, names },
				table.encode(table.keyValues(key)),
				code,
			),
			column,
		);
		const found = await rowsByKey(this.modelClass, [key], this.tx);
		const [row] = found.values();
		if (!row) return undefined;
		const held = table.decode(row);
		const { shown, from, status } = names;
		return Object.fromEntries(
			[column, shown, from, status].map(name => [name, held[name]]),
		);
	}

	private send(
		key: readonly Value[],
		column: string,
		text: Value,
	): Promise<void> {
		return this.run(
			text === null
				? this.removal(key, column)
				: this.upsert(key, column, text),
			column,
		);
	}

	/** Runs `statement`, which writes a text of `column`. */
	private async run(
		statement: StatementSource,
		column: string,
	): Promise<void> {
		const { database } = this.modelClass;
		try {
			await database.run(statement, this.tx);
		} catch (error) {
			throw TextWriter.named(error, column);
		}
	}

	private upsert(
		key: readonly Value[],
		column: string,
		text: Value,
	): TextUpsert {
		const { layout, code } = this.language;
		const { table } = this.modelClass;
		return new TextUpsert(
			layout,
			{ table: table.name, column, names: this.columns[column]! },
			table.keyValues(key),
			code,
			text,
		);
	}

	private removal(key: readonly Value[], column: string): DeleteBuilder {
		const { layout, code } = this.language;
		return this.modelClass.table.primaryKey.columns.reduce(
			(located, name, index) => located.where(name, key[index]!),
			DeleteBuilder.from(this.columns[column]!.texts).where(
				layout.columns.language,
				code,
			),
		);
	}

	/** Of each version, what the database says of the texts written. */
	private async answer(
		rows: readonly WrittenTexts<M>[],
		keys: readonly (readonly unknown[])[],
	): Promise<Answered<M>> {
		const { table } = this.modelClass;
		const found = await rowsByKey(this.modelClass, keys, this.tx);
		const missing: M[] = [];
		const computed = new Map<M, Record<string, unknown>>();
		for (const { model, key, set } of rows) {
			const signature = table.storedSignature(
				table.primaryKey.columns,
				key,
			);
			const row = signature === null ? undefined : found.get(signature);
			if (!row) {
				missing.push(model);
				continue;
			}
			const held = table.decode(row);
			const names = Object.keys(set).flatMap(column => {
				const { shown, from, status } = this.columns[column]!;
				return [shown, from, status];
			});
			computed.set(
				model,
				Object.fromEntries(names.map(name => [name, held[name]])),
			);
		}
		return { missing, computed };
	}

	/** A text another row has is told by the app's column, in place of those of the texts. */
	private static named(error: unknown, column: string): unknown {
		if (!(error instanceof DatabaseError) || error.code !== 'unique')
			return error;
		const { message, code, cause, statement, transactionEnded } = error;
		return new DatabaseError(
			message,
			code,
			cause,
			statement,
			transactionEnded,
			[column],
		);
	}
}
