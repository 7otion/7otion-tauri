import type { Database } from '../database/database';
import type { AfterCommitFailure } from '../errors';
import type { Shown } from '../history/history';
import type { MovedRow } from '../history/types';
import type { WireWritten } from '../history/wire';
import { IdentityMap } from '../model/identity-map';
import { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import { LiveRegistry, type Entry } from '../query/live';
import { DeleteRules } from '../relations/delete-rules';
import { RowsAgain } from './rows-again';
import { VersionWrites } from './version-writes';

/**
 * Makes the models show rows no write of theirs told of: what going through the history changed,
 * and what Rust wrote.
 */
export class OutsideWrites {
	private readonly map: IdentityMap;
	private readonly registry: LiveRegistry;
	private readonly rows: RowsAgain;
	private readonly versions: VersionWrites;

	constructor(private readonly database: Database) {
		this.map = IdentityMap.of(database);
		this.registry = LiveRegistry.of(database);
		this.rows = new RowsAgain(database);
		this.versions = new VersionWrites(database);
	}

	/**
	 * Runs in a turn. Unless `isAsked`, a table nothing on the page follows is not read. The rows
	 * by the first model of each table, and the texts by their versions.
	 */
	async show(rows: readonly WireWritten[], isAsked: boolean): Promise<Shown> {
		const moved: MovedRow[] = [];
		const entries: Entry[] = [];
		const failures: AfterCommitFailure[] = [];
		// The models read another database by now, whose rows these are not.
		if (Model.$default !== this.database) return { moved, failures: [] };
		const byTable = OutsideWrites.byTable(rows);
		for (const [table, written] of byTable) {
			for (const [index, modelClass] of this.classesOver(
				table,
			).entries()) {
				const isFirst = index === 0;
				if (!this.isFollowed(modelClass) && !(isAsked && isFirst))
					continue;
				try {
					const arrivals = written.flatMap(
						row => RowsAgain.arrival(modelClass, row) ?? [],
					);
					const found = await this.rows.entriesOf(
						modelClass,
						arrivals,
					);
					entries.push(...found);
					if (isFirst)
						moved.push(
							...found.map(({ kind, model }) => ({
								kind,
								model,
							})),
						);
				} catch (error) {
					// As a row the model refuses: the write stands, whatever one table's rows do.
					failures.push({ source: modelClass.name, error });
				}
			}
		}
		// Before the lists, which load the versions a row that joins them has not.
		const versions = await this.versions.told(byTable, isAsked);
		moved.push(...versions.moved);
		failures.push(...versions.failures);
		failures.push(...(await this.rows.follow(entries)));
		return { moved, failures };
	}

	private static byTable(
		rows: readonly WireWritten[],
	): Map<string, WireWritten[]> {
		const byTable = new Map<string, WireWritten[]>();
		for (const row of rows) {
			const same = byTable.get(row.table);
			if (same) same.push(row);
			else byTable.set(row.table, [row]);
		}
		return byTable;
	}

	/** The models of `table`: those that define it, then their subclasses in use. */
	private classesOver(table: string): ModelClass<any>[] {
		const defined = DeleteRules.classesOver(table);
		const tables = new Set<object>(
			defined.map(modelClass => modelClass.table),
		);
		const used = [...this.map.classes(), ...this.registry.classes()].filter(
			modelClass => tables.has((modelClass as ModelClass).table),
		) as ModelClass<any>[];
		return [...new Set([...defined, ...used])];
	}

	private isFollowed(modelClass: ModelClass<any>): boolean {
		return this.map.holds(modelClass) || this.registry.follows(modelClass);
	}
}
