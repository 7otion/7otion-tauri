import type { Random } from './random';

export type Layout = {
	/** Rules for the rows, every fourth of which is `special`. */
	css: string;
	/** Of the list. */
	list: string;
	/** Of the element around it. */
	around: string;
	heading?: number;
};

export type LayoutKind = {
	make: (random: Random) => Layout;
	isGrid?: boolean;
	/** Whether the heights of the rows are no whole pixels. */
	hasFractions?: boolean;
};

const FLEX = 'display: flex; flex-direction: column;';
const WHOLE = '.list > li { break-inside: avoid }';

function columns(more = '', height = 400): string {
	return `width: 1100px; height: ${height}px; columns: 200px; column-gap: 20px; column-fill: auto; ${more}`;
}

/** Lists in one column, which rows can also be carried between. */
export const PLAIN_LAYOUTS: Record<string, LayoutKind> = {
	'a flex list with a gap': {
		make: random => ({
			css: '',
			list: `${FLEX} gap: ${random.between(0, 12)}px`,
			around: 'width: 200px',
		}),
	},
	'a grid of one column': {
		make: random => ({
			css: '',
			list: `display: grid; gap: ${random.between(0, 12)}px`,
			around: 'width: 200px',
		}),
	},
	'margins between the rows': {
		make: random => ({
			css: `.list > li:not(:last-child) { margin-bottom: ${random.between(1, 12)}px }`,
			list: '',
			around: 'width: 200px',
		}),
	},
	'a list with padding and a border': {
		make: random => ({
			css: '',
			list: `${FLEX} gap: 4px; padding: ${random.between(0, 20)}px; border: ${random.between(0, 6)}px solid; box-sizing: ${random.pick(['border-box', 'content-box'])}`,
			around: 'width: 240px',
		}),
	},
};

export const LAYOUTS: Record<string, LayoutKind> = {
	...PLAIN_LAYOUTS,
	'rows whose margins collapse': {
		make: random => ({
			css: `.list > li { margin: ${random.between(4, 12)}px 0 }`,
			list: random.pick(['', 'padding: 5px', 'border: 3px solid']),
			around: 'width: 200px',
		}),
	},
	'fractions of pixels': {
		make: random => ({
			css: '',
			list: `${FLEX} gap: ${random.pick([0, 2.5, 6.4])}px`,
			around: 'width: 200px',
		}),
		hasFractions: true,
	},
	'a list that scrolls itself': {
		make: () => ({
			css: '.list > li { flex-shrink: 0 }',
			list: `${FLEX} gap: 4px; height: 300px; overflow: auto`,
			around: 'width: 200px',
		}),
	},
	'a grid, rows first': {
		make: random => ({
			css: '',
			list: `display: grid; grid-template-columns: repeat(${random.between(1, 6)}, 90px); gap: ${random.between(0, 12)}px`,
			around: 'width: 700px',
		}),
		isGrid: true,
	},
	'a grid, columns first': {
		make: random => ({
			css: '',
			list: `display: grid; grid-auto-flow: column; grid-template-rows: repeat(${random.between(1, 5)}, 50px); grid-auto-columns: 90px; gap: 8px`,
			around: 'width: 1100px',
		}),
		isGrid: true,
	},
	'over columns': {
		make: random => ({
			css: WHOLE,
			list: '',
			around: columns('', random.between(250, 500)),
		}),
	},
	'over columns, with margins': {
		make: random => ({
			css: `.list > li { break-inside: avoid; margin: ${random.between(3, 20)}px 0 }`,
			list: '',
			around: columns(),
		}),
	},
	'over columns, with a gap and fractions of pixels': {
		make: random => ({
			css: WHOLE,
			list: `${FLEX} gap: ${random.pick([0, 4, 6.4])}px`,
			around: columns(),
		}),
		hasFractions: true,
	},
	'over columns, with padding and borders': {
		make: random => ({
			css: `${WHOLE} .special { margin-left: 24px }`,
			list: `padding: ${random.between(0, 20)}px; border: 3px solid`,
			around: columns(
				`padding: ${random.between(1, 30)}px; border: 5px solid`,
			),
		}),
	},
	'over columns, evened out': {
		make: () => ({
			css: WHOLE,
			list: '',
			around: 'width: 1100px; columns: 200px; column-gap: 20px',
		}),
	},
	'over columns, from right to left': {
		make: () => ({
			css: WHOLE,
			list: '',
			around: columns('direction: rtl'),
		}),
	},
	'over columns, below a heading': {
		make: random => ({
			css: WHOLE,
			list: '',
			around: columns(),
			heading: random.between(20, 120),
		}),
	},
	'over columns, below a heading across all of them': {
		make: () => ({
			css: `${WHOLE} .heading { column-span: all }`,
			list: '',
			around: columns(),
			heading: 50,
		}),
	},
	'over columns some rows are higher than': {
		make: () => ({
			css: `${WHOLE} .special { min-height: 300px }`,
			list: '',
			around: columns('', 260),
		}),
	},
};
