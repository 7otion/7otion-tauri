/** Models over the harness's `cookbook` migrations: translated tables on both sides of one that is not. */

import { Model } from '../../src/model/model';
import type { Collection } from '../../src/query/collection.svelte';
import { Column } from '../../src/schema/column';

export class Chapter extends Model<typeof Chapter.schema> {
	static readonly schema = this.define({
		table: 'cookbook_chapters',
		columns: {
			id: Column.uuid().primary().generated(),
			title: Column.text().nocase(),
		},
	});

	declare recipes: Collection<Recipe>;

	static readonly relations = {
		recipes: this.hasMany(() => Recipe, { foreignKey: 'chapter_id' }),
	};
}

export class Author extends Model<typeof Author.schema> {
	static readonly schema = this.define({
		table: 'cookbook_authors',
		columns: {
			id: Column.integer().primary().generated(),
			name: Column.text(),
		},
	});

	declare recipes: Collection<Recipe>;

	static readonly relations = {
		recipes: this.hasMany(() => Recipe, { foreignKey: 'author_id' }),
	};
}

export class Recipe extends Model<typeof Recipe.schema> {
	static readonly schema = this.define({
		table: 'cookbook_recipes',
		columns: {
			id: Column.integer().primary().generated(),
			chapter_id: Column.uuid(),
			author_id: Column.integer().nullable(),
			title: Column.text(),
			about: Column.text().nullable(),
			minutes: Column.integer(),
		},
	});

	static readonly mutators = this.mutate({
		title: value => value.trim(),
	});

	declare chapter: Chapter | null;
	declare author: Author | null;
	declare steps: Collection<Step>;
	declare opening: Step | null;
	declare tags: Collection<Tag>;
	declare notes: Collection<Note>;

	static readonly relations = {
		chapter: this.belongsTo(() => Chapter, {
			foreignKey: 'chapter_id',
			onDelete: 'cascade',
		}),
		author: this.belongsTo(() => Author, {
			foreignKey: 'author_id',
			onDelete: 'nullify',
		}),
		steps: this.hasMany(() => Step, { foreignKey: 'recipe_id' }),
		opening: this.hasOne(() => Step, { foreignKey: 'recipe_id' }),
		tags: this.belongsToMany(() => Tag, {
			pivot: () => Tagging,
			foreignPivotKey: 'recipe_id',
			relatedPivotKey: 'tag_id',
		}),
		notes: this.morphMany(() => Note, {
			foreignKey: 'target_id',
			typeColumn: 'target_kind',
			typeValue: 'recipe',
		}),
	};
}

export class Step extends Model<typeof Step.schema> {
	static readonly schema = this.define({
		table: 'cookbook_steps',
		columns: {
			id: Column.integer().primary().generated(),
			recipe_id: Column.integer(),
			text: Column.text(),
		},
	});

	declare recipe: Recipe | null;

	static readonly relations = {
		recipe: this.belongsTo(() => Recipe, {
			foreignKey: 'recipe_id',
			onDelete: 'cascade',
		}),
	};
}

export class Tag extends Model<typeof Tag.schema> {
	static readonly schema = this.define({
		table: 'cookbook_tags',
		columns: {
			id: Column.integer().primary().generated(),
			label: Column.text(),
		},
	});

	declare recipes: Collection<Recipe>;

	static readonly relations = {
		recipes: this.belongsToMany(() => Recipe, {
			pivot: () => Tagging,
			foreignPivotKey: 'tag_id',
			relatedPivotKey: 'recipe_id',
		}),
	};
}

export class Tagging extends Model<typeof Tagging.schema> {
	static readonly schema = this.define({
		table: 'cookbook_taggings',
		columns: {
			id: Column.integer().primary().generated(),
			recipe_id: Column.integer(),
			tag_id: Column.integer(),
		},
	});

	static readonly relations = {
		recipe: this.belongsTo(() => Recipe, {
			foreignKey: 'recipe_id',
			onDelete: 'cascade',
		}),
		tag: this.belongsTo(() => Tag, {
			foreignKey: 'tag_id',
			onDelete: 'cascade',
		}),
	};
}

export class Note extends Model<typeof Note.schema> {
	static readonly schema = this.define({
		table: 'cookbook_notes',
		columns: {
			id: Column.integer().primary().generated(),
			target_kind: Column.text(),
			target_id: Column.integer(),
			body: Column.text(),
		},
	});

	declare target: Recipe | Step | null;

	static readonly relations = {
		target: this.morphTo<Recipe | Step>({
			typeColumn: 'target_kind',
			keyColumn: 'target_id',
			types: { recipe: () => Recipe, step: () => Step },
			onDelete: 'cascade',
		}),
	};
}

/** Not recorded. */
export class Tip extends Model<typeof Tip.schema> {
	static readonly schema = this.define({
		table: 'cookbook_tips',
		columns: {
			id: Column.integer().primary().generated(),
			text: Column.text(),
			level: Column.text()
				.oneOf(['easy', 'hard', 'facile', 'difficile'])
				.nullable(),
			tags: Column.json<string[]>().nullable(),
			created_at: Column.date(),
			updated_at: Column.date(),
		},
		timestamps: true,
	});
}
