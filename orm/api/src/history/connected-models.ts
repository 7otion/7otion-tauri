import type { Database } from '../database/database';
import { DeleteRules } from '../relations/delete-rules';
import { OutsideWrites } from '../write/outside-writes';
import type { HistoryModels, Shown } from './history';
import { ToldRow } from './told-row';
import type { Clash, RowDifference } from './types';
import type {
	Wire,
	WireClash,
	WireDifference,
	WireRelations,
	WireRow,
	WireWritten,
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

	show(rows: readonly WireWritten[], isAsked: boolean): Promise<Shown> {
		return this.outside.show(rows, isAsked);
	}

	clash({ id, reason, column, now, step, others, ...ref }: WireClash): Clash {
		const row = new ToldRow(this.database, ref);
		const value = (side: Wire | WireRow): unknown =>
			column === null
				? row.row(side as WireRow | null)
				: row.value(column, side as Wire);
		return {
			...row.ref,
			id,
			reason,
			column: column === null ? null : row.column(column),
			now: value(now),
			step: value(step),
			others: others.map(other => new ToldRow(this.database, other).ref),
		};
	}

	difference({ kind, before, after, ...ref }: WireDifference): RowDifference {
		const row = new ToldRow(this.database, ref);
		return {
			...row.ref,
			kind: row.kind(kind),
			before: row.row(before),
			after: row.row(after),
		};
	}
}
