/** Models over the harness's `story` migrations: recorded tables, beside two that are not. */

import { Model } from '../../src/model/model';
import type { Collection } from '../../src/query/collection.svelte';
import { Column } from '../../src/schema/column';
import { ConnectionStore } from '../../src/store/connection-store';

export class Picture extends Model<typeof Picture.schema> {
	static readonly schema = this.define({
		table: 'story_pictures',
		columns: {
			id: Column.integer().primary().generated(),
			file: Column.text(),
		},
	});
}

export class Action extends Model<typeof Action.schema> {
	static readonly schema = this.define({
		table: 'story_actions',
		columns: { step_id: Column.integer().primary(), text: Column.text() },
	});
}

export class Place extends Model<typeof Place.schema> {
	static readonly schema = this.define({
		table: 'story_places',
		columns: {
			id: Column.integer().primary().generated(),
			name: Column.text(),
		},
	});
}

export class Scene extends Model<typeof Scene.schema> {
	static readonly schema = this.define({
		table: 'story_scenes',
		columns: {
			id: Column.integer().primary().generated(),
			title: Column.text(),
			position: Column.text(),
			place_id: Column.integer().nullable(),
			mood: Column.json<{ words: string[] }>().nullable(),
			created_at: Column.date('unix_ms'),
			updated_at: Column.date('unix_ms'),
		},
		timestamps: true,
	});

	declare place: Place | null;
	declare lines: Collection<Line>;
	declare notes: Collection<Note>;

	static readonly relations = {
		place: this.belongsTo(() => Place, {
			foreignKey: 'place_id',
			onDelete: 'nullify',
		}),
		lines: this.hasMany(() => Line, { foreignKey: 'scene_id' }),
		notes: this.morphMany(() => Note, {
			foreignKey: 'target_id',
			typeColumn: 'target_kind',
			typeValue: 'scene',
		}),
	};
}

export class Line extends Model<typeof Line.schema> {
	static readonly schema = this.define({
		table: 'story_lines',
		columns: {
			id: Column.integer().primary().generated(),
			scene_id: Column.integer(),
			text: Column.text(),
			size: Column.integer().generated(),
		},
	});

	declare scene: Scene | null;
	declare shot: Shot | null;
	declare pictures: Collection<Picture>;

	static readonly relations = {
		scene: this.belongsTo(() => Scene, {
			foreignKey: 'scene_id',
			onDelete: 'cascade',
		}),
		shot: this.hasOne(() => Shot, { foreignKey: 'line_id' }),
		pictures: this.belongsToMany(() => Picture, {
			pivot: () => Shot,
			foreignPivotKey: 'line_id',
			relatedPivotKey: 'picture_id',
		}),
	};
}

export class Shot extends Model<typeof Shot.schema> {
	static readonly schema = this.define({
		table: 'story_shots',
		columns: {
			id: Column.integer().primary().generated(),
			line_id: Column.integer(),
			picture_id: Column.integer().nullable(),
		},
	});

	static readonly relations = {
		line: this.belongsTo(() => Line, {
			foreignKey: 'line_id',
			onDelete: 'cascade',
		}),
		picture: this.belongsTo(() => Picture, {
			foreignKey: 'picture_id',
			onDelete: 'restrict',
		}),
	};
}

export class Note extends Model<typeof Note.schema> {
	static readonly schema = this.define({
		table: 'story_notes',
		columns: {
			id: Column.integer().primary().generated(),
			target_kind: Column.text(),
			target_id: Column.integer(),
			text: Column.text(),
		},
	});

	static readonly relations = {
		target: this.morphTo<Scene | Line>({
			typeColumn: 'target_kind',
			keyColumn: 'target_id',
			types: { scene: () => Scene, line: () => Line },
			onDelete: 'cascade',
		}),
	};
}

/** Its key columns are declared in another order than the table's. */
export class Tag extends Model<typeof Tag.schema> {
	static readonly schema = this.define({
		table: 'story_tags',
		columns: {
			name: Column.text().primary(),
			scene_id: Column.integer().primary(),
		},
	});

	static readonly relations = {
		scene: this.belongsTo(() => Scene, {
			foreignKey: 'scene_id',
			onDelete: 'cascade',
		}),
	};
}

export class Outline extends ConnectionStore {
	shown = $state('');
	readonly scenes = this.query(() => Scene.query().orderBy('position'));
	readonly lines = this.counted(() => Line.query());
	readonly words = this.summed(() => Line.query(), 'size');
	readonly foggy = this.query(() =>
		Scene.query().whereHas('notes', notes => notes.where('text', 'fog')),
	);
	readonly pictures = this.query(() => Picture.query().orderBy('id'));
}
