import { Model } from '../../src/model/model';
import { Author, Chapter, Note, Recipe, Step, Tag, Tagging } from './cookbook';
import type { TranslatedBed } from './translated';

/** The rows of one cookbook, and how each French text differs from its base text. */
export interface Shelf {
	chapter: Chapter;
	author: Author;
	/** 'Soup' in English and 'Potage' in French, its about 'Zeste'. */
	soup: Recipe;
	/** 'Apple pie', with an outdated 'Tarte'. */
	pie: Recipe;
	/** 'Bread', without a word of French, and without an about. */
	bread: Recipe;
	/** Of the soup: 'Chop', in French 'Couper'. */
	chop: Step;
	/** Of the soup: 'Boil', without French. */
	boil: Step;
	/** Of the pie: 'Bake', in French 'Cuire'. */
	bake: Step;
	/** On the soup and the pie: 'Winter', in French 'Hiver'. */
	winter: Tag;
	/** On the soup: 'Salty', in French 'Trop salé'. */
	salty: Note;
	/** On 'Chop': 'Finely', in French 'Finement'. */
	finely: Note;
}

/** Fills the cookbook of `bed`, open in English, French and Arabic, and writes its French past the page. */
export async function shelved(bed: TranslatedBed): Promise<Shelf> {
	await bed.open();
	const chapter = await Chapter.create({ title: 'Meals' });
	const author = await Author.create({ name: 'Ann' });
	const recipe = { chapter_id: chapter.id, author_id: author.id };
	const [soup, pie, bread] = (await Recipe.createMany([
		{ ...recipe, title: 'Soup', about: 'Warm', minutes: 40 },
		{ ...recipe, title: 'Pie', about: 'Sweet', minutes: 90 },
		{ ...recipe, title: 'Bread', about: null, minutes: 180 },
	])) as [Recipe, Recipe, Recipe];
	const [chop, boil, bake] = (await Step.createMany([
		{ recipe_id: soup.id, text: 'Chop' },
		{ recipe_id: soup.id, text: 'Boil' },
		{ recipe_id: pie.id, text: 'Bake' },
	])) as [Step, Step, Step];
	const winter = await Tag.create({ label: 'Winter' });
	await Tagging.createMany(
		[soup, pie].map(({ id }) => ({ recipe_id: id, tag_id: winter.id })),
	);
	const [salty, finely] = (await Note.createMany([
		{ target_kind: 'recipe', target_id: soup.id, body: 'Salty' },
		{ target_kind: 'step', target_id: chop.id, body: 'Finely' },
	])) as [Note, Note];

	await bed.translate(chapter, 'title', 'fr', 'Repas');
	await bed.translate(soup, 'title', 'fr', 'Potage');
	await bed.translate(soup, 'about', 'fr', 'Zeste');
	await bed.translate(pie, 'title', 'fr', 'Tarte');
	await bed.translate(chop, 'text', 'fr', 'Couper');
	await bed.translate(bake, 'text', 'fr', 'Cuire');
	await bed.translate(winter, 'label', 'fr', 'Hiver');
	await bed.translate(salty, 'body', 'fr', 'Trop salé');
	await bed.translate(finely, 'body', 'fr', 'Finement');
	await pie.update({ title: 'Apple pie' });
	return {
		chapter,
		author,
		soup,
		pie,
		bread,
		chop,
		boil,
		bake,
		winter,
		salty,
		finely,
	};
}

/** The version of `row` in `language`, loaded for it. */
export async function versionOf<M extends Model>(
	row: M,
	language = 'fr',
): Promise<M> {
	await row.loadLanguages(language);
	return row.in(language);
}
