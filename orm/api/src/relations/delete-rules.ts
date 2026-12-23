import type { Database } from '../database/database';
import {
	Statement,
	type Row,
	type StatementResult,
} from '../database/statement';
import type { Transaction } from '../database/transaction';
import { OrmError } from '../errors';
import type { WirePointer, WireRelations } from '../history/wire';
import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import type { ModelQuery } from '../query/model-query';
import { Column } from '../schema/column';
import { Chunks } from '../sql/chunks';
import { BelongsTo } from './belongs-to';
import { MorphTo } from './morph-to';
import type { OnDelete } from './on-delete';
import type { AnyRelation } from './relation';

export interface DeleteRule {
	readonly childClass: ModelClass<any>;
	readonly relation: string;
	readonly onDelete: OnDelete;
	readonly columns: readonly string[];
	readonly parentColumns: readonly string[];
	readonly emptied: readonly string[];
	readonly typeValue: string | null;
	readonly typeColumn: string | null;
}

interface ForeignKey {
	child: string;
	parent: string;
	from: string[];
	to: (string | null)[];
}

interface ColumnInfo {
	required: boolean;
	primary: boolean;
}

const SCHEMA = new Statement(
	'SELECT m.name AS tbl, f.id AS fk, f.seq AS seq, f."table" AS parent, ' +
		'f."from" AS col, f."to" AS target, NULL AS required, NULL AS pk ' +
		'FROM sqlite_master AS m JOIN pragma_foreign_key_list(m.name) AS f ' +
		"WHERE m.type = 'table' " +
		'UNION ALL ' +
		'SELECT m.name, NULL, c.cid, NULL, c.name, NULL, c."notnull", c.pk ' +
		'FROM sqlite_master AS m JOIN pragma_table_info(m.name) AS c ' +
		"WHERE m.type = 'table' " +
		'ORDER BY tbl, fk, seq',
);

export class DeleteRules {
	private static readonly classes: ModelClass<any>[] = [];
	private static readonly present = new WeakMap<
		Database,
		ReadonlySet<string>
	>();

	static register(modelClass: ModelClass<any>): void {
		DeleteRules.classes.push(modelClass);
	}

	/** The models that define `table`, in the order they were loaded. */
	static classesOver(table: string): ModelClass<any>[] {
		return DeleteRules.classes.filter(
			modelClass =>
				!modelClass.table.isView &&
				DeleteRules.lower(modelClass.table.name) ===
					DeleteRules.lower(table),
		);
	}

	/** Every rule between the tables of `database`, and the columns its models stamp. */
	static relations(database: Database): WireRelations {
		const present = DeleteRules.present.get(database);
		const pointers = new Map<string, WirePointer>();
		const stamps: Record<string, string[]> = {};
		for (const parentClass of DeleteRules.classes) {
			const { table } = parentClass;
			if (
				table.isView ||
				(present && !present.has(DeleteRules.lower(table.name)))
			)
				continue;
			const stamp = table.timestamps.columns?.updatedAt;
			if (stamp) stamps[table.name] = [stamp];
			for (const rule of DeleteRules.pointingAt(parentClass, database)) {
				const pointer = DeleteRules.pointer(rule, parentClass);
				// Two models of one table declare it twice.
				pointers.set(JSON.stringify(pointer), pointer);
			}
		}
		return { pointers: [...pointers.values()], stamps };
	}

	private static pointer(
		rule: DeleteRule,
		parentClass: ModelClass<any>,
	): WirePointer {
		return {
			child: rule.childClass.table.name,
			columns: rule.columns,
			parent: parentClass.table.name,
			parentColumns: rule.parentColumns,
			emptied: rule.emptied,
			kind:
				rule.typeColumn === null
					? null
					: [rule.typeColumn, String(rule.typeValue)],
			onDelete: rule.onDelete,
		};
	}

	/** Refuses a delete that would take rows undo could not bring back. */
	private static checkRecorded(
		database: Database,
		recorded: ReadonlySet<string>,
	): void {
		if (recorded.size === 0) return;
		const names = new Set([...recorded].map(DeleteRules.lower));
		const lost = DeleteRules.relations(database).pointers.filter(
			({ child, parent, onDelete }) =>
				onDelete === 'cascade' &&
				names.has(DeleteRules.lower(parent)) &&
				!names.has(DeleteRules.lower(child)),
		);
		if (lost.length === 0) return;
		throw new OrmError(
			'[orm] Deleting a recorded row would delete rows undo cannot bring back:\n' +
				lost
					.map(
						({ child, columns, parent }) =>
							`  ${child}.${columns.join(', ')} cascades from ${parent}, and ${child} is not recorded.`,
					)
					.join('\n') +
				'\nMark the table with recorded() in a migration, or give the relation another onDelete.',
		);
	}

	static pointingAt(
		parentClass: ModelClass<any>,
		database: Database,
	): DeleteRule[] {
		const present = DeleteRules.present.get(database);
		const rules: DeleteRule[] = [];
		for (const childClass of DeleteRules.classes) {
			if (
				present &&
				!present.has(DeleteRules.lower(childClass.table.name))
			)
				continue;
			for (const [name, relation] of DeleteRules.relationsOf(
				childClass,
			)) {
				if (relation instanceof BelongsTo) {
					if (
						!relation.onDelete ||
						!relation
							.relatedClass()
							.table.isSameAs(parentClass.table)
					)
						continue;
					rules.push({
						childClass,
						relation: name,
						onDelete: relation.onDelete,
						columns: relation.foreignKey,
						parentColumns: relation.ownerKey,
						emptied: relation.foreignKey,
						typeValue: null,
						typeColumn: null,
					});
				} else if (relation instanceof MorphTo && relation.onDelete) {
					const types = relation.typesOf(parentClass.table);
					if (types.length === 0) continue;
					const keyColumn = MorphTo.keyColumnOf(parentClass);
					for (const type of types) {
						rules.push({
							childClass,
							relation: name,
							onDelete: relation.onDelete,
							columns: [relation.keyColumn],
							parentColumns: [keyColumn],
							emptied: [relation.typeColumn, relation.keyColumn],
							typeValue: type,
							typeColumn: relation.typeColumn,
						});
					}
				}
			}
		}
		return rules;
	}

	static async rowsOf(
		rule: DeleteRule,
		parentClass: ModelClass<any>,
		parents: readonly Model[],
		tx: Transaction,
	): Promise<Model[]> {
		const keys = DeleteRules.keysOf(
			rule,
			parentClass,
			await DeleteRules.pointedAt(rule, parentClass, parents, tx),
		);
		if (keys.length === 0) return [];
		let query: ModelQuery<Model> = rule.childClass.query();
		if (rule.typeColumn !== null) {
			query = query.whereAnyOf([rule.typeColumn], [[rule.typeValue]]);
		}
		return query.getForKeys(rule.columns, keys, tx);
	}

	static async check(
		database: Database,
		send: (statement: Statement) => Promise<StatementResult>,
		recorded: ReadonlySet<string>,
	): Promise<void> {
		const { rows } = await send(SCHEMA);
		const tables = new Map<string, Map<string, ColumnInfo>>();
		const keys = new Map<string, ForeignKey>();
		for (const row of rows) DeleteRules.read(row, tables, keys);
		DeleteRules.present.set(database, new Set(tables.keys()));

		const problems = [
			...[...keys.values()].flatMap(key => DeleteRules.unruled(key)),
			...DeleteRules.unfit(tables),
		];
		if (problems.length === 0) {
			DeleteRules.checkRecorded(database, recorded);
			return;
		}

		const places =
			problems.length === 1 ? 'one place' : `${problems.length} places`;
		throw new OrmError(
			`[orm] The database's foreign keys and the models' delete rules don't fit, in ${places}:\n` +
				problems.map(problem => `  ${problem}`).join('\n') +
				"\nEach foreign key needs onDelete on the belongsTo that follows it: 'cascade', 'nullify' or 'restrict'.",
		);
	}

	private static read(
		row: Row,
		tables: Map<string, Map<string, ColumnInfo>>,
		keys: Map<string, ForeignKey>,
	): void {
		const table = DeleteRules.lower(String(row['tbl']));
		const column = String(row['col']);
		if (row['fk'] === null) {
			const columns = tables.get(table) ?? new Map<string, ColumnInfo>();
			columns.set(DeleteRules.lower(column), {
				required: Number(row['required']) === 1,
				primary: Number(row['pk']) > 0,
			});
			tables.set(table, columns);
			return;
		}
		const id = `${table}/${String(row['fk'])}`;
		const key = keys.get(id) ?? {
			child: table,
			parent: DeleteRules.lower(String(row['parent'])),
			from: [],
			to: [],
		};
		key.from.push(column);
		key.to.push(row['target'] === null ? null : String(row['target']));
		keys.set(id, key);
	}

	private static unruled(key: ForeignKey): string[] {
		const pointing = `${key.child}.${key.from.join(', ')} points at ${key.parent}`;
		const followers: [ModelClass<any>, string, BelongsTo<any>][] = [];
		for (const childClass of DeleteRules.classes) {
			if (DeleteRules.lower(childClass.table.name) !== key.child)
				continue;
			for (const [name, relation] of DeleteRules.relationsOf(
				childClass,
			)) {
				if (
					relation instanceof BelongsTo &&
					DeleteRules.follows(relation, key)
				)
					followers.push([childClass, name, relation]);
			}
		}
		if (followers.some(([, , relation]) => relation.onDelete !== null))
			return [];
		const [follower] = followers;
		if (follower) {
			const [childClass, name] = follower;
			return [
				`${pointing}, and ${childClass.name}'s relation '${name}' has no onDelete.`,
			];
		}
		return [
			`${pointing}, and no model of ${key.child} declares a belongsTo that follows it.`,
		];
	}

	private static follows(relation: BelongsTo<any>, key: ForeignKey): boolean {
		const related = relation.relatedClass().table;
		if (DeleteRules.lower(related.name) !== key.parent) return false;
		const to = key.to.every(column => column === null)
			? related.primaryKey.columns
			: key.to;
		return (
			DeleteRules.same(relation.foreignKey, key.from) &&
			DeleteRules.same(relation.ownerKey, to)
		);
	}

	private static unfit(
		tables: ReadonlyMap<string, ReadonlyMap<string, ColumnInfo>>,
	): string[] {
		const problems: string[] = [];
		for (const childClass of DeleteRules.classes) {
			const table = DeleteRules.lower(childClass.table.name);
			const columns = tables.get(table);
			if (!columns) continue;
			for (const [name, relation] of DeleteRules.relationsOf(
				childClass,
			)) {
				const emptied = DeleteRules.emptiedBy(relation);
				const owner = `${childClass.name}'s relation '${name}'`;
				for (const column of emptied) {
					const info = columns.get(DeleteRules.lower(column));
					if (!info) {
						problems.push(
							`${owner} says onDelete: 'nullify', but ${table} has no column ${column} to empty.`,
						);
					} else if (info.primary) {
						problems.push(
							`${owner} says onDelete: 'nullify', but ${table}.${column} is part of its primary key, so it can't be emptied.`,
						);
					} else if (info.required) {
						problems.push(
							`${owner} says onDelete: 'nullify', but ${table}.${column} is NOT NULL, so it can't be emptied.`,
						);
					}
				}
			}
		}
		return problems;
	}

	private static emptiedBy(relation: AnyRelation): readonly string[] {
		if (relation instanceof BelongsTo && relation.onDelete === 'nullify')
			return relation.foreignKey;
		if (relation instanceof MorphTo && relation.onDelete === 'nullify')
			return [relation.typeColumn, relation.keyColumn];
		return [];
	}

	/** Each parent's values in the columns the rule points at, read here for a parent selected without them. */
	private static async pointedAt(
		rule: DeleteRule,
		parentClass: ModelClass<any>,
		parents: readonly Model[],
		tx: Transaction,
	): Promise<unknown[][]> {
		const { table } = parentClass;
		const primary = table.primaryKey.columns;
		const held: unknown[][] = [];
		const unread: unknown[][] = [];
		for (const { $attributes } of parents) {
			const values = rule.parentColumns.map(column =>
				$attributes.get(column),
			);
			if (values.includes(undefined))
				unread.push($attributes.persistedKey());
			else held.push(values);
		}

		for (const chunk of Chunks.of(unread, primary.length)) {
			const rows = await parentClass
				.query()
				.select(...([...primary, ...rule.parentColumns] as never[]))
				.whereAnyOf(primary, chunk)
				.rows(tx);
			for (const row of rows) {
				const read = table.decode(row);
				held.push(rule.parentColumns.map(column => read[column]));
			}
		}
		return held;
	}

	private static keysOf(
		rule: DeleteRule,
		parentClass: ModelClass<any>,
		pointedAt: readonly (readonly unknown[])[],
	): unknown[][] {
		const parentTable = parentClass.table;
		const childTable = rule.childClass.table;
		const seen = new Set<string>();
		const keys: unknown[][] = [];
		for (const values of pointedAt) {
			if (parentTable.signature(rule.parentColumns, values) === null)
				continue;
			const translated = rule.columns.map((column, index) =>
				DeleteRules.translate(
					parentTable.column(rule.parentColumns[index]!),
					childTable.column(column),
					values[index],
				),
			);
			const signature = childTable.signature(rule.columns, translated);
			if (signature === null || seen.has(signature)) continue;
			seen.add(signature);
			keys.push(translated);
		}
		return keys;
	}

	private static translate(
		from: Column,
		to: Column,
		value: unknown,
	): unknown {
		const stored = Column.asStored(from.encode(value));
		try {
			return to.decode(stored);
		} catch {
			return value;
		}
	}

	private static relationsOf(
		modelClass: ModelClass<any>,
	): [string, AnyRelation][] {
		return Object.entries(modelClass.relations);
	}

	private static same(
		first: readonly (string | null)[],
		second: readonly (string | null)[],
	): boolean {
		return (
			first.length === second.length &&
			first.every(
				(column, index) =>
					DeleteRules.lower(String(column)) ===
					DeleteRules.lower(String(second[index])),
			)
		);
	}

	private static lower(name: string): string {
		return name.toLowerCase();
	}
}
