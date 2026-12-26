const SLIDE_MS = 150;

/** How everything moves to its place, so that rows and the lists around them go together. */
export const SLIDE = {
	get timing(): KeyframeAnimationOptions {
		const isReduced = matchMedia(
			'(prefers-reduced-motion: reduce)',
		).matches;
		return { duration: isReduced ? 0 : SLIDE_MS, easing: 'ease-out' };
	},
};
