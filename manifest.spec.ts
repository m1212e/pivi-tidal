import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appManifestSchema } from '@pivi/sdk/manifest';
import { coverUrlOf } from './api';
import { pollStatusOf } from './auth';

// The manifest ships as an image label and the host refuses an image whose
// label doesn't validate, so a typo here is an uninstallable app.
describe('the TIDAL app manifest', () => {
	const manifest = appManifestSchema.parse(JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8')));

	it('validates against the schema the host uses', () => {
		expect(manifest.id).toBe('tidal');
	});

	it('declares what the app actually does', () => {
		expect(manifest.features).toEqual(['dashboard', 'screen', 'playback']);
		expect(manifest.entryScreenId).toBe('browse');
	});

	it('lists every host the app contacts', () => {
		expect(manifest.network?.domains).toEqual(
			expect.arrayContaining(['auth.tidal.com', 'openapi.tidal.com', 'listen.tidal.com', 'resources.tidal.com'])
		);
	});
});

describe('pollStatusOf', () => {
	it('keeps polling while the code waits for the person', () => {
		expect(pollStatusOf({ status: 403 })).toEqual({ status: 'pending' });
		expect(pollStatusOf({ status: 401 })).toEqual({ status: 'pending' });
	});

	it('reports an expired code', () => {
		expect(pollStatusOf({ status: 404 })).toEqual({ status: 'expired' });
		expect(pollStatusOf({ status: 410 })).toEqual({ status: 'expired' });
	});

	it('surfaces a definitive refusal', () => {
		expect(pollStatusOf({ status: 400, error: 'invalid_request', error_description: 'nope' })).toEqual({
			status: 'error',
			message: 'nope'
		});
	});
});

describe('coverUrlOf', () => {
	it('spreads the image id over its path', () => {
		expect(coverUrlOf('a1b2c3d4e5', 320)).toBe('https://resources.tidal.com/images/a1/b2/c3/d4/e5/320x320.jpg');
	});

	it('answers nothing without an id', () => {
		expect(coverUrlOf(undefined)).toBeUndefined();
	});
});
