import type { Transaction } from '../database/transaction';
import { OrmError } from '../errors';
import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import { VersionClasses } from './version-classes';

/** What becomes of a version a row holds already: read `anew`, or `kept`. */
export type HeldVersions = 'anew' | 'kept';

/** Loads rows in other languages and has each row hold its versions: one statement per language. */
export class VersionLoader {
	constructor(
		private readonly languages: readonly string[],
		private readonly tx?: Transaction,
		private readonly held: HeldVersions = 'anew',
	) {}

	/** Opens the file. Refuses a language it has not, and a model that has no versions. */
	static async assertLoadable(
		modelClass: ModelClass<any>,
		languages: readonly string[],
		tx?: Transaction,
	): Promise<void> {
		const { database } = modelClass;
		await database.languages.$assertAll(languages, tx);
		for (const language of languages)
			VersionClasses.of(database).classFor(modelClass, language);
	}

	async load(
		rows: readonly Model[],
		modelClass: ModelClass<any>,
	): Promise<void> {
		if (rows.length === 0) return;
		for (const language of this.languages) {
			if (!this.isThere(language, modelClass)) continue;
			// Rows read before `Model.connect()` switched files have no versions in the one now open.
			for (const row of rows) row.$assertCurrent();
			const versionClass = VersionClasses.of(
				modelClass.database,
			).classFor(modelClass, language);
			if (versionClass !== modelClass)
				await this.loadIn(language, rows, versionClass);
		}
	}

	/** A language removed since rows were first loaded in it is passed over. A transaction may have added one of its own. */
	private isThere(language: string, { database }: ModelClass<any>): boolean {
		return (
			this.tx !== undefined || database.languages.all.includes(language)
		);
	}

	private async loadIn(
		language: string,
		rows: readonly Model[],
		versionClass: ModelClass<any>,
	): Promise<void> {
		const waiting =
			this.held === 'kept'
				? rows.filter(row => !row.$versions.get(language)?.$exists)
				: rows;
		if (waiting.length === 0) return;
		VersionLoader.assertKeysRead(waiting);

		const found = await this.read(waiting, versionClass);
		for (const row of waiting) {
			const signature = row.$attributes.persistedKeySignature();
			const version = found.get(signature);
			if (version) row.$versions.hold(language, version, this.tx);
		}
	}

	/** The versions of `rows` by key. A change put right meanwhile did not know them, so they are read again after it. */
	private async read(
		rows: readonly Model[],
		versionClass: ModelClass<any>,
	): Promise<Map<string | null, Model>> {
		const classes = VersionClasses.of(versionClass.database);
		const { name, primaryKey } = versionClass.table;
		let versions: Model[];
		let seen: number;
		do {
			seen = classes.changesOf(name);
			versions = await versionClass.query().getForKeys(
				primaryKey.columns,
				rows.map(row => row.$attributes.persistedKey()),
				this.tx,
			);
		} while (seen !== classes.changesOf(name));
		return new Map(
			versions.map(version => [
				version.$attributes.persistedKeySignature(),
				version,
			]),
		);
	}

	private static assertKeysRead(rows: readonly Model[]): void {
		const keyless = rows.find(
			row => row.$attributes.persistedKeySignature() === null,
		);
		if (!keyless) return;
		const { name, table } = keyless.constructor as unknown as ModelClass;
		throw new OrmError(
			`[orm] ${name} rows were selected without ${table.primaryKey.columns.join(', ')}, ` +
				'which their languages are loaded by. Select it too.',
		);
	}
}
