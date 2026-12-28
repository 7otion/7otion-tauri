import { OrmError } from '../errors';
import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import type { WriteKind } from '../query/live';
import type { LanguageSource } from './language-source';

/**
 * Refuses what a write of `models` through `modelClass` may not do to a version of a row: it is no
 * row of its own, so there is only changing its texts, through its own class.
 */
export function refuseVersions(
	modelClass: ModelClass<any>,
	kind: WriteKind,
	models: readonly Model[] = [],
): void {
	const version = [
		modelClass,
		...models.map(model => model.constructor as ModelClass),
	].find(
		own =>
			own.$language !== null &&
			!(kind === 'updated' && own === modelClass),
	);
	if (version) throw new OrmError(refusalOf(version, kind));
}

/** Refuses a version among the members of a relation, whose texts would be taken for the row's own. */
export function refuseMember(
	{ name, $language }: ModelClass<any>,
	relation: string,
): void {
	if (!$language) return;
	throw new OrmError(
		`[orm] ${name} is a row in the language '${$language.code}' and no row of its own, so it is ` +
			`no member of '${relation}'. Give the row it is a version of.`,
	);
}

/** Refuses to give a relation of a version its members, which the row has. */
export function refuseSync(
	{ name, $language }: ModelClass<any>,
	relation: string,
): void {
	if (!$language) return;
	throw new OrmError(
		`[orm] ${name} is a row in the language '${$language.code}' and no row of its own, so it gives ` +
			`'${relation}' no members. Sync it on the row it is a version of.`,
	);
}

/** The language of a version of a row; refuses the row itself, whose text is what the translations of `column` are made from. */
export function requireVersion(
	{ name, $language }: ModelClass<any>,
	column: string,
): LanguageSource {
	if ($language) return $language;
	throw new OrmError(
		`[orm] ${name}.${column} is the base text here, and no translation of it. Ask the row in ` +
			"another language: row.in('fr').",
	);
}

/** Refuses a version where every language of its row is meant. */
export function refuseVersion(
	{ name, $language }: ModelClass<any>,
	column: string,
): void {
	if (!$language) return;
	throw new OrmError(
		`[orm] ${name} is a row in the language '${$language.code}' alone, and confirmTranslations() is ` +
			`about every language. Ask it of the row itself, or say confirm('${column}') here.`,
	);
}

function refusalOf(
	{ name, $language }: ModelClass<any>,
	kind: WriteKind,
): string {
	const { code } = $language!;
	const subject = `[orm] ${name} is a row in the language '${code}' and no row of its own`;
	switch (kind) {
		case 'created':
			return (
				`${subject}: it is there while its row and the language are. Create the row itself, or ` +
				`give the file the language with languages.add('${code}'), and write its texts then.`
			);
		case 'deleted':
			return (
				`${subject}, so it cannot be deleted. Delete the row itself, or take a translation away ` +
				'with clear().'
			);
		case 'updated':
			return (
				`${subject}, so it is not written among rows. Save it on its own, with save() or ` +
				'update(); a transaction keeps several together.'
			);
	}
}
