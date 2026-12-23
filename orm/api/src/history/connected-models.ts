import type { Database } from '../database/database';
import type { AfterCommitFailure } from '../errors';
import type { ModelClass } from '../model/types';
import { DeleteRules } from '../relations/delete-rules';
import { OutsideWrites } from '../write/outside-writes';
import type { HistoryModels } from './history';
import type { Clash, MovedRow, RowDifference, RowRef } from './types';
import {
	decodeWire,
	type Wire,
	type WireClash,
	type WireDifference,
	type WireRelations,
	type WireRow,
	type WireRowRef,
	type WireWritten,
} from './wire';

/** The history of a database in the terms of the models connected to it. */
export class ConnectedModels implements HistoryModels {
	private readonly outside: OutsideWrites;

	constructor(private readonly database: Database) {
		this.outside = new OutsideWrites(database);
	}

	relations(): WireRelations {
		return DeleteRules.relations(this.database);
	}

	show(
		rows: readonly WireWritten[],
		stand: () => void,
		isAsked: boolean,
	): Promise<{ moved: MovedRow[]; failures: AfterCommitFailure[] }> {
		return this.outside.show(rows, stand, isAsked);
	}

	clash({ id, reason, column, now, step, others, ...row }: WireClash): Clash {
		const ref = ConnectedModels.ref(row);
		const value = (side: Wire | WireRow): unknown =>
			column === null
				? ConnectedModels.row(ref.model, side as WireRow | null)
				: ConnectedModels.value(ref.model, column, side as Wire);
		return {
			...ref,
			id,
			reason,
			column,
			now: value(now),
			step: value(step),
			others: others.map(other => ConnectedModels.ref(other)),
		};
	}

	difference({ kind, before, after, ...row }: WireDifference): RowDifference {
		const ref = ConnectedModels.ref(row);
		return {
			...ref,
			kind,
			before: ConnectedModels.row(ref.model, before),
			after: ConnectedModels.row(ref.model, after),
		};
	}

	private static ref({ table, key }: WireRowRef): RowRef {
		const model = DeleteRules.classesOver(table)[0] ?? null;
		return { table, model, key: ConnectedModels.row(model, key) ?? {} };
	}

	private static row(
		model: ModelClass | null,
		row: WireRow | null,
	): Record<string, unknown> | null {
		if (row === null) return null;
		return Object.fromEntries(
			Object.entries(row).map(([column, value]) => [
				column,
				ConnectedModels.value(model, column, value),
			]),
		);
	}

	/** As the model reads the column; as it is stored where no model does, or the model refuses it. */
	private static value(
		model: ModelClass | null,
		column: string,
		value: Wire,
	): unknown {
		const stored = decodeWire(value);
		try {
			return model ? model.table.column(column).decode(stored) : stored;
		} catch {
			return stored;
		}
	}
}
