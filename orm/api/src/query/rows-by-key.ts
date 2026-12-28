import type { Row } from '../database/statement';
import type { Transaction } from '../database/transaction';
import type { ModelClass } from '../model/types';
import { Chunks } from '../sql/chunks';

/** The rows of `modelClass` that have one of `keys`, as they are stored, by the signature of their key. */
export async function rowsByKey(
	modelClass: ModelClass<any>,
	keys: readonly (readonly unknown[])[],
	tx?: Transaction,
): Promise<Map<string, Row>> {
	const { table } = modelClass;
	const { columns } = table.primaryKey;
	const byKey = new Map<string, Row>();
	for (const chunk of Chunks.of(keys, columns.length)) {
		const found = await modelClass
			.query()
			.whereAnyOf(columns, chunk)
			.rows(tx);
		for (const row of found) {
			const signature = table.storedSignature(
				columns,
				columns.map(column => row[column]),
			);
			if (signature !== null) byKey.set(signature, row);
		}
	}
	return byKey;
}
