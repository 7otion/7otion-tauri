import { describe, expect, test } from 'bun:test';

import { storage } from '../../test-kit/storage';

describe('the kit’s localStorage', () => {
	for (const key of ['items', 'length', 'getItem', 'clear', 'theme'])
		test(`keeps a value under the key '${key}'`, () => {
			storage.setItem(key, '1');
			storage.setItem('other', '2');

			expect([storage.getItem(key), storage.length]).toEqual(['1', 2]);

			storage.clear();
			expect([storage.getItem(key), storage.length]).toEqual([null, 0]);
		});
});
