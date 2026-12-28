import type { Row } from '../database/statement';
import { OrmError } from '../errors';
import { Column } from '../schema/column';
import { Table, type TableDefinition } from '../schema/table';
import {
	translatedTable,
	type TranslatedColumn,
	type TranslationLayout,
} from './layout';

/**
 * A model's table as its version in a language reads it. A translated column has two faces there:
 * the translation, held under the column's name and null while there is none, and the text it
 * shows, held under a name of its own.
 */
export class VersionTable extends Table {
	/** By the name of a column of the view, the one it is held in. */
	private readonly held = new Map<string, string>();
	/** By the column a text to show is held in, the one it shows. */
	private readonly shows = new Map<string, string>();
	/** By a translated column, those of the view that tell of its translation. */
	private readonly told = new Map<string, readonly string[]>();
	/** What is no column of the model's own. */
	private readonly added: ReadonlySet<string>;

	/** `owner` is the version's class, which errors name. */
	constructor(
		definition: TableDefinition<any>,
		private readonly owner: string,
		layout: TranslationLayout,
	) {
		const translated = translatedTable(layout, definition.table);
		const beside = translated
			? VersionTable.beside(definition, translated.columns, layout)
			: {};
		super(
			{
				...definition,
				columns: {
					...definition.columns,
					...VersionTable.translations(
						definition,
						translated?.columns,
					),
					...beside,
				},
				// They tell of the row, which no write of a version changes.
				timestamps: false,
			},
			owner,
		);
		this.added = new Set(Object.keys(beside));
		for (const [column, { text, shown, from, status }] of Object.entries(
			translated?.columns ?? {},
		)) {
			this.held.set(column, shown).set(text, column);
			this.shows.set(shown, column);
			this.told.set(column, [text, from, status]);
		}
	}

	/** The translated columns as they hold a translation: `''` is none. */
	private static translations(
		{ columns }: TableDefinition<any>,
		translated: Readonly<Record<string, TranslatedColumn>> = {},
	): Record<string, Column> {
		return Object.fromEntries(
			Object.keys(translated)
				.filter(name => name in columns)
				.map(name => [
					name,
					(columns[name] as Column).nullable().emptyToNull(),
				]),
		);
	}

	/** What the version has beside the model's columns, all of it the database's to say. */
	private static beside(
		{ columns }: TableDefinition<any>,
		translated: Readonly<Record<string, TranslatedColumn>>,
		layout: TranslationLayout,
	): Record<string, Column> {
		const text = Column.text().nullable().generated();
		const beside: Record<string, Column> = {
			[layout.columns.language]: text,
		};
		for (const [name, { shown, from, status }] of Object.entries(
			translated,
		)) {
			const column = columns[name] as Column | undefined;
			beside[shown] = column?.generated() ?? text;
			beside[from] = text;
			beside[status] = text;
		}
		return beside;
	}

	override decode(row: Row): Record<string, unknown> {
		return super.decode(
			Object.fromEntries(
				Object.entries(row).map(([name, value]) => [
					this.held.get(name) ?? name,
					value,
				]),
			),
		);
	}

	override shownAs(column: string): string {
		return this.held.get(column) ?? column;
	}

	override shownIn(held: string): string {
		return this.shows.get(held) ?? held;
	}

	override readWith(column: string): readonly string[] {
		return this.told.get(column) ?? [];
	}

	override own<T>(values: Readonly<Record<string, T>>): Record<string, T> {
		return Object.fromEntries(
			Object.entries(values).filter(([name]) => !this.added.has(name)),
		);
	}

	override shown(
		values: Readonly<Record<string, unknown>>,
	): Readonly<Record<string, unknown>> {
		return Object.fromEntries(
			Object.keys(this.own(values)).map(name => [
				name,
				values[this.shownAs(name)],
			]),
		);
	}

	/** What is not translated stays the frozen value of the row. */
	override isEditedInPlace(column: string): boolean {
		return this.held.has(column) && super.isEditedInPlace(column);
	}

	/** Null is a translation taken away, and no text. */
	override isForMutator(value: unknown): boolean {
		return value !== null && super.isForMutator(value);
	}

	override assertChangeable(column: string): void {
		if (this.held.has(column)) return;
		throw new OrmError(
			`[orm] ${this.owner}.${column} is not translated, so it is the row's own and the same in ` +
				'every language. Change it on the row itself.',
		);
	}
}
