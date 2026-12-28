import type { Database } from '../database/database';
import type { AfterCommitFailure } from '../errors';
import type { Shown } from '../history/history';
import type { MovedRow } from '../history/types';
import type { WireWritten } from '../history/wire';
import { IdentityMap } from '../model/identity-map';
import { Model } from '../model/model';
import { StandIns } from '../model/stand-ins';
import type { ModelClass } from '../model/types';
import { LiveRegistry, type Entry, type WriteKind } from '../query/live';
import { DeleteRules } from '../relations/delete-rules';
import type { LanguageModels } from '../translate/languages';
import {
	translatedIn,
	translatedTable,
	type TranslatedPlace,
	type TranslationLayout,
} from '../translate/layout';
import { VersionClasses } from '../translate/version-classes';
import { RowsAgain, type Arrival } from './rows-again';

/** What one commit of the page did to a row. */
interface WrittenRow {
	model: Model;
	kind: WriteKind;
	columns: Set<string>;
	/** The signature of the key it had before. */
	before: string;
}

/** A row written elsewhere, or a text of it. */
interface ToldRow extends Omit<WireWritten, 'table'> {
	/** The language of the text; null for the row itself, which every version shows. */
	language: string | null;
}

/**
 * Keeps the versions of rows right. One shows its row's columns and that row's translations, so it
 * is shown again when either changed, and the live values of its class with it; one nobody holds
 * is not read. All of it runs in a turn, before the lists of the rows themselves are put right:
 * those load the versions a row that joins them does not hold.
 */
export class VersionWrites implements LanguageModels {
	private readonly map: IdentityMap;
	private readonly registry: LiveRegistry;
	private readonly classes: VersionClasses;
	private readonly rows: RowsAgain;

	constructor(private readonly database: Database) {
		this.map = IdentityMap.of(database);
		this.registry = LiveRegistry.of(database);
		this.classes = VersionClasses.of(database);
		this.rows = new RowsAgain(database);
	}

	/** After a commit of the page, which `entries` tell of. */
	async written(entries: readonly Entry[]): Promise<AfterCommitFailure[]> {
		if (this.classes.isEmpty) return [];
		const byTable = VersionWrites.writtenIn(entries);
		return this.show(byTable.keys(), versionClass =>
			this.entriesOfWritten(
				versionClass,
				byTable.get(VersionWrites.tableOf(versionClass))!,
			),
		);
	}

	/**
	 * After a write made elsewhere: its rows by table, the app's own and those of their texts. Where
	 * `isAsked`, each text moved the version of its table's first model, which is read for it.
	 */
	async told(
		rows: ReadonlyMap<string, readonly WireWritten[]>,
		isAsked: boolean,
	): Promise<Shown> {
		const { $layout } = this.database.languages;
		if (!$layout) return { moved: [], failures: [] };
		const byTable = VersionWrites.toldIn(rows, $layout);
		const asked = isAsked ? this.versionsOf(byTable) : null;
		const moved: MovedRow[] = [];
		const failures = await this.show(byTable.keys(), async versionClass => {
			const told = byTable.get(VersionWrites.tableOf(versionClass))!;
			const isMoved = asked?.has(versionClass) === true;
			const entries = await this.entriesOfTold(
				versionClass,
				told,
				isMoved,
			);
			if (isMoved)
				moved.push(...VersionWrites.moved(versionClass, told, entries));
			return entries;
		});
		return { moved, failures };
	}

	/** The class of each version whose texts are told of, by the first model of its table. */
	private versionsOf(
		byTable: ReadonlyMap<string, readonly ToldRow[]>,
	): Set<ModelClass<any>> {
		const { all } = this.database.languages;
		const versions = new Set<ModelClass<any>>();
		for (const [table, told] of byTable) {
			const [modelClass] = DeleteRules.classesOver(table);
			if (!modelClass) continue;
			for (const language of new Set(told.map(row => row.language))) {
				if (language !== null && all.includes(language))
					versions.add(this.classes.classFor(modelClass, language));
			}
		}
		return versions;
	}

	/** The versions among `entries` whose texts `told` tells of. */
	private static moved(
		versionClass: ModelClass<any>,
		told: readonly ToldRow[],
		entries: readonly Entry[],
	): MovedRow[] {
		const { code } = versionClass.$language!;
		const texts = new Set(
			told
				.filter(({ language }) => language === code)
				.map(row => RowsAgain.arrival(versionClass, row)?.signature),
		);
		return entries
			.filter(({ kind, key }) => kind !== 'deleted' && texts.has(key!))
			.map(({ model }) => ({ kind: 'updated', model }));
	}

	/** A language that goes takes its versions along; one that comes back brings them back. What goes by them asks again: of a row nobody holds a version of, nothing else tells. */
	async languagesChanged(
		codes: readonly string[],
	): Promise<AfterCommitFailure[]> {
		const changed = this.classes
			.all()
			.filter(({ $language }) => codes.includes($language!.code));
		const failures = await this.show(
			new Set(changed.map(VersionWrites.tableOf)),
			async versionClass =>
				changed.includes(versionClass)
					? this.entriesOfLanguage(versionClass)
					: [],
		);
		if (!this.isConnected) return failures;
		for (const error of await this.registry.refetch(changed))
			failures.push({ source: 'collections', error });
		return failures;
	}

	unsavedTexts(): Model[] {
		const { $layout } = this.database.languages;
		return this.map.unsaved().filter(row => {
			const { table } = row.constructor as ModelClass;
			return $layout && translatedTable($layout, table.name);
		});
	}

	/** Shows again what `entriesOf` reads for each version class over `tables`. */
	private async show(
		tables: Iterable<string>,
		entriesOf: (versionClass: ModelClass<any>) => Promise<Entry[]>,
	): Promise<AfterCommitFailure[]> {
		const entries: Entry[] = [];
		const failures: AfterCommitFailure[] = [];
		for (const table of tables) {
			this.classes.changed(table);
			for (const versionClass of this.classes.over(table)) {
				// The models read another database by now, or none.
				if (!this.isConnected) return [];
				try {
					entries.push(...(await entriesOf(versionClass)));
				} catch (error) {
					if (this.isConnected)
						failures.push({ source: versionClass.name, error });
				}
			}
		}
		if (entries.length > 0)
			failures.push(...(await this.rows.follow(entries)));
		return failures;
	}

	private get isConnected(): boolean {
		return this.database.isOpen && Model.$default === this.database;
	}

	/** Every version is found before any changes: a key may have passed from one row to another. */
	private async entriesOfWritten(
		versionClass: ModelClass<any>,
		rows: readonly WrittenRow[],
	): Promise<Entry[]> {
		if (!this.hasLanguageOf(versionClass)) return [];
		const isFollowed = this.registry.follows(versionClass);
		const versions = rows.map(
			row => [row, this.versionOf(row, versionClass)] as const,
		);

		const gone: Entry[] = [];
		const arrivals: Arrival[] = [];
		for (const [row, version] of versions) {
			const { model, kind, columns, before } = row;
			const arrival: Arrival = {
				...VersionWrites.arrival(model, kind),
				columns: [...columns],
				model: version,
			};
			const isUsed = version !== undefined || isFollowed;
			if (kind === 'deleted') {
				const signature = before;
				if (isUsed)
					gone.push(
						this.rows.gone(versionClass, { ...arrival, signature }),
					);
				continue;
			}
			// The row made now is another than the one deleted under the key before.
			if (!version) this.map.revive(versionClass, arrival.signature);
			else if (before !== arrival.signature)
				this.map.leave(version, before);
			if (isUsed) arrivals.push(arrival);
		}
		return arrivals.length === 0
			? gone
			: [...gone, ...(await this.rows.entriesOf(versionClass, arrivals))];
	}

	private async entriesOfTold(
		versionClass: ModelClass<any>,
		rows: readonly ToldRow[],
		isAsked: boolean,
	): Promise<Entry[]> {
		if (!this.hasLanguageOf(versionClass)) return [];
		const { code } = versionClass.$language!;
		const isFollowed = this.registry.follows(versionClass);
		const arrivals = new Map<string, Arrival>();
		for (const row of rows) {
			if (row.language !== null && row.language !== code) continue;
			const arrival = RowsAgain.arrival(versionClass, row);
			if (
				arrival &&
				(isFollowed ||
					(isAsked && row.language !== null) ||
					this.map.knows(versionClass, arrival.signature))
			)
				VersionWrites.add(arrivals, arrival);
		}
		return arrivals.size === 0
			? []
			: this.rows.entriesOf(versionClass, [...arrivals.values()]);
	}

	private async entriesOfLanguage(
		versionClass: ModelClass<any>,
	): Promise<Entry[]> {
		const isThere = this.hasLanguageOf(versionClass);
		const arrivals = this.map
			.known(versionClass)
			.filter(version => version.$exists !== isThere)
			.map(version =>
				VersionWrites.arrival(version, isThere ? 'created' : 'deleted'),
			);
		if (arrivals.length === 0) return [];
		return isThere
			? this.rows.entriesOf(versionClass, arrivals)
			: arrivals.map(arrival => this.rows.gone(versionClass, arrival));
	}

	/** Whether the file is translated to it: the main language has no versions. */
	private hasLanguageOf({ $language }: ModelClass<any>): boolean {
		const { main, all } = this.database.languages;
		const { code } = $language!;
		return code !== main && all.includes(code);
	}

	/** The one the row holds, or else the one held under the key it had. */
	private versionOf(
		{ model, before }: WrittenRow,
		versionClass: ModelClass<any>,
	): Model | undefined {
		const loaded = model.$versions.get(versionClass.$language!.code);
		const own = loaded && StandIns.owner(loaded);
		return own?.constructor === versionClass && !own.$scope
			? own
			: this.map.get(versionClass, before);
	}

	/** By table, what the commit did to each row, however many of its writes had it. A version tells of its own. */
	private static writtenIn(
		entries: readonly Entry[],
	): Map<string, WrittenRow[]> {
		const byTable = new Map<string, WrittenRow[]>();
		const rows = new Map<Model, WrittenRow>();
		for (const { model, kind, changes, key, isStray } of entries) {
			const { $language } = model.constructor as ModelClass;
			if (isStray || key === null || $language) continue;
			let row = rows.get(model);
			if (!row) {
				row = { model, kind, columns: new Set(), before: key };
				rows.set(model, row);
				const table = VersionWrites.tableOf(
					model.constructor as ModelClass,
				);
				const others = byTable.get(table);
				if (others) others.push(row);
				else byTable.set(table, [row]);
			}
			// Created or deleted, it is no less so for being updated since.
			if (kind !== 'updated') row.kind = kind;
			for (const column of Object.keys(changes)) row.columns.add(column);
		}
		return byTable;
	}

	/** By the app's table, what was told of its rows and of their texts. */
	private static toldIn(
		rows: ReadonlyMap<string, readonly WireWritten[]>,
		layout: TranslationLayout,
	): Map<string, ToldRow[]> {
		const byTable = new Map<string, ToldRow[]>();
		for (const [name, written] of rows) {
			const texts = translatedIn(layout, name);
			const table = (texts?.table ?? name).toLowerCase();
			const told = byTable.get(table) ?? [];
			byTable.set(table, told);
			for (const row of written)
				told.push(
					texts
						? {
								kind: 'updated',
								columns: VersionWrites.columnsOf(texts),
								key: row.key,
								language: String(
									row.key[layout.columns.language],
								),
							}
						: { ...row, language: null },
				);
		}
		return byTable;
	}

	/** The columns of a version that a change of a text of `place` may change. */
	private static columnsOf({ column, names }: TranslatedPlace): string[] {
		return [column, names.shown, names.from, names.status];
	}

	/** A row told of with its texts is told once, as what became of the row. */
	private static add(arrivals: Map<string, Arrival>, arrival: Arrival): void {
		const { signature } = arrival;
		const other = arrivals.get(signature);
		if (!other) {
			arrivals.set(signature, arrival);
			return;
		}
		arrivals.set(signature, {
			...arrival,
			kind: arrival.kind === 'updated' ? other.kind : arrival.kind,
			columns: [...other.columns, ...arrival.columns],
		});
	}

	private static arrival(model: Model, kind: WriteKind): Arrival {
		const { $attributes } = model;
		return {
			kind,
			columns: [],
			key: $attributes.persistedKey(),
			signature: $attributes.persistedKeySignature()!,
			model,
		};
	}

	/** The name of its table, as SQLite compares it. */
	private static tableOf(this: void, { table }: ModelClass<any>): string {
		return table.name.toLowerCase();
	}
}
