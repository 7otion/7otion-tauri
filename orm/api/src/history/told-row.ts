import type { Database } from '../database/database';
import type { ModelClass } from '../model/types';
import type { WriteKind } from '../query/live';
import { DeleteRules } from '../relations/delete-rules';
import {
	translatedIn,
	type TranslatedPlace,
	type TranslationLayout,
} from '../translate/layout';
import type { RowRef } from './types';
import { decodeWire, type Wire, type WireRow, type WireRowRef } from './wire';

/** The column of a translation the crate tells of, where the app knows it. */
interface Told {
	/** The app's column whose codec reads it. */
	column: string;
	name: string;
}

/**
 * A row the crate tells of in the app's terms. A translation is a row of a hidden table: it is told
 * as what it is of the app's own row, in its language, and one that is not there as null texts.
 */
export class ToldRow {
	readonly ref: RowRef;
	private readonly model: ModelClass | null;
	/** By the name of a column of the hidden table; null for a row of a table the app may know. */
	private readonly texts: ReadonlyMap<string, Told> | null;

	constructor({ languages }: Database, { table, key }: WireRowRef) {
		const { $layout, main } = languages;
		const place = $layout && translatedIn($layout, table);
		const own = place ? place.table : table;
		this.model = DeleteRules.classesOver(own)[0] ?? null;
		if (!place) {
			this.texts = null;
			this.ref = this.refTo(own, key, main);
			return;
		}
		this.texts = ToldRow.textsOf(place, $layout);
		const { [$layout.columns.language]: language, ...ownKey } = key;
		this.ref = this.refTo(own, ownKey, String(language));
	}

	private static textsOf(
		{ column, names }: TranslatedPlace,
		{ columns }: TranslationLayout,
	): Map<string, Told> {
		return new Map([
			[columns.text, { column, name: column }],
			[columns.from, { column, name: names.from }],
		]);
	}

	private refTo(
		table: string,
		key: WireRow,
		language: string | null,
	): RowRef {
		return { table, model: this.model, key: this.decoded(key), language };
	}

	/** A translation made or taken away is an update of the row it is of. */
	kind(told: WriteKind): WriteKind {
		return this.texts ? 'updated' : told;
	}

	column(told: string): string {
		return this.texts?.get(told)?.name ?? told;
	}

	/** The columns of one side of a change; null where there is no row. */
	row(side: WireRow | null): Record<string, unknown> | null {
		if (!this.texts) return side && this.decoded(side);
		return Object.fromEntries(
			[...this.texts]
				.filter(([told]) => side === null || told in side)
				.map(([told, { name }]) => [
					name,
					this.value(told, side?.[told] ?? null),
				]),
		);
	}

	/** As the model reads the column; as it is stored where no model does, or the model refuses it. */
	value(told: string, value: Wire): unknown {
		const stored = decodeWire(value);
		const column = this.texts?.get(told)?.column ?? told;
		try {
			return this.model
				? this.model.table.column(column).decode(stored)
				: stored;
		} catch {
			return stored;
		}
	}

	private decoded(row: WireRow): Record<string, unknown> {
		return Object.fromEntries(
			Object.entries(row).map(([column, value]) => [
				column,
				this.value(column, value),
			]),
		);
	}
}
