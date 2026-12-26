/** `order` brought up to date with `keys`: without those that are gone, new ones behind the one they follow in `keys`. */
export function mergedOrder<Key>(
	order: readonly Key[],
	keys: readonly Key[],
): Key[] {
	const placed = new Set(order);
	const first: Key[] = [];
	const behind = new Map<Key, Key[]>();
	let followers = first;
	for (const key of keys) {
		if (!placed.has(key)) {
			followers.push(key);
			continue;
		}
		followers = [];
		behind.set(key, followers);
	}
	const known = order.flatMap(key => {
		const followersOfKey = behind.get(key);
		return followersOfKey ? [key, ...followersOfKey] : [];
	});
	return [...first, ...known];
}
