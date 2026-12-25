export type Size = { readonly width: number; readonly height: number };
export type Point = { readonly x: number; readonly y: number };

/** How large a picture is shown, and how far its middle is from the middle of the stage. */
export type View = Point & { readonly scale: number };

export function fitScale(
	picture: Size,
	stage: Size,
	isEnlarged: boolean,
): number {
	const scale = Math.min(
		stage.width / picture.width,
		stage.height / picture.height,
	);
	return isEnlarged ? scale : Math.min(scale, 1);
}

/** The view at another scale, with the same spot of the picture still at `point`. */
export function scaledAt(view: View, scale: number, point: Point): View {
	const ratio = scale / view.scale;
	return {
		scale,
		x: point.x - (point.x - view.x) * ratio,
		y: point.y - (point.y - view.y) * ratio,
	};
}

/** The nearest view without a gap at one side of the stage while the picture goes past the other. */
export function keptOnStage(view: View, picture: Size, stage: Size): View {
	const roomX = Math.max(0, picture.width * view.scale - stage.width) / 2;
	const roomY = Math.max(0, picture.height * view.scale - stage.height) / 2;
	return {
		scale: view.scale,
		x: clamp(view.x, -roomX, roomX),
		y: clamp(view.y, -roomY, roomY),
	};
}

/** Where the picture's top left corner is on the stage. Between two pixels it would be blurred. */
export function cornerOf(view: View, picture: Size, stage: Size): Point {
	return {
		x: Math.round((stage.width - picture.width * view.scale) / 2 + view.x),
		y: Math.round(
			(stage.height - picture.height * view.scale) / 2 + view.y,
		),
	};
}

export function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}
