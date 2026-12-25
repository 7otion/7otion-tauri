import {
	clamp,
	cornerOf,
	fitScale,
	keptOnStage,
	type Point,
	scaledAt,
	type Size,
	type View,
} from './view';

type ZoomOptions = {
	picture: () => Size;
	stage: () => Size;
	maxZoom: () => number;
	isEnlarged: () => boolean;
};

const MIDDLE: Point = { x: 0, y: 0 };
/** Shown smaller than this, a picture has more to show at its own size. */
const NEARLY_OWN_SIZE = 0.8;
const CLOSER_LOOK = 2.5;

/** How close one picture is looked at. Points are measured from the middle of the stage. */
export class Zoom {
	readonly #options: ZoomOptions;
	/** Null while the picture fits the stage. */
	#chosen = $state.raw<View | null>(null);
	#isAnimated = $state(false);
	readonly #fit: number = $derived.by(() => {
		const { picture, stage, isEnlarged } = this.#options;
		return fitScale(picture(), stage(), isEnlarged());
	});
	readonly #max: number = $derived.by(() =>
		Math.max(this.#fit, this.#options.maxZoom()),
	);
	readonly #view: View = $derived.by(() => {
		const { picture, stage } = this.#options;
		if (!this.isZoomed) return { ...MIDDLE, scale: this.#fit };
		return keptOnStage(this.#chosen!, picture(), stage());
	});
	readonly #corner: Point = $derived.by(() => {
		const { picture, stage } = this.#options;
		return cornerOf(this.#view, picture(), stage());
	});

	constructor(options: ZoomOptions) {
		this.#options = options;
	}

	get scale(): number {
		return this.#view.scale;
	}

	get corner(): Point {
		return this.#corner;
	}

	get isZoomed(): boolean {
		return this.#chosen !== null && this.#chosen.scale > this.#fit;
	}

	get canZoom(): boolean {
		return this.#max > this.#fit;
	}

	/** Whether the last change was a step, which looks better on the way than at once. */
	get isAnimated(): boolean {
		return this.#isAnimated;
	}

	by(factor: number, at: Point = MIDDLE): void {
		this.zoomTo(this.scale * factor, at);
	}

	/** Goes to the picture's own size, or closer where it is shown at about that already. */
	toggle(at: Point): void {
		if (this.isZoomed) this.reset();
		else if (this.#fit < NEARLY_OWN_SIZE) this.zoomTo(1, at);
		else this.zoomTo(this.#fit * CLOSER_LOOK, at);
	}

	reset(): void {
		this.#isAnimated = true;
		this.#chosen = null;
	}

	/** Returns what moves the picture by a distance from where it is now. */
	grab(): (distance: Point) => void {
		const start = this.#view;
		return ({ x, y }) => {
			this.#isAnimated = false;
			this.#chosen = { ...start, x: start.x + x, y: start.y + y };
		};
	}

	private zoomTo(scale: number, at: Point): void {
		this.#isAnimated = true;
		const next = clamp(scale, this.#fit, this.#max);
		const { picture, stage } = this.#options;
		this.#chosen = keptOnStage(
			scaledAt(this.#view, next, at),
			picture(),
			stage(),
		);
	}
}
