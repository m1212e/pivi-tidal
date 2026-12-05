// Entry point of the TIDAL app: speaks the host protocol over stdin/stdout
// (see @pivi/sdk/protocol.ts). Sign-in is the SDK's device login (auth.ts):
// a code to enter at link.tidal.com on the phone. The account's favorite
// tracks, search and albums come from the catalog API (api.ts); a track plays
// its unencrypted AAC stream, the only one TIDAL serves without DRM. The
// sessionId is the track id, which `resolveStream` maps to its stream.
import type { HomeCard } from '@pivi/sdk/dashboard';
import type { UiNode } from '@pivi/sdk/ui';
import { defineApp } from '@pivi/sdk/app';
import { albumTracks, favoriteTracks, playback, searchTracks, type Track } from './api';
import {
	beginDeviceCode,
	isSignedIn,
	loadSession,
	pollForTokens,
	signOut,
	type DeviceCode,
	type PollStatus
} from './auth';
import { CLIENT_ID } from './config';

const SCREEN_ID = 'browse';
const SIDEBAR_WIDTH = '14rem';
const DASHBOARD_CARDS = 15;
const EMPTY_ERROR = "Couldn't load this right now.";
const NOT_CONFIGURED = 'Register your own TIDAL developer app and put its client pair in config.ts, then publish your own image (see AGENTS.md).';

function log(level: 'warn' | 'error', message: string) {
	console.error(`[${level}] ${message}`);
}

// --- state ---------------------------------------------------------------

let favorites: Track[] | undefined;
let openAlbum: { id: string; title: string; coverUrl?: string; tracks?: Track[] } | undefined;
let searchState: { query: string; results?: Track[] } | undefined;
// Keys that last failed to load.
const failed = new Set<string>();
// The in-progress device-code prompt, while a sign-in runs.
let signInCode: (DeviceCode & { status: PollStatus; message?: string }) | undefined;

// --- rendering -----------------------------------------------------------

function durationLabel(seconds: number): string | undefined {
	if (!seconds) return undefined;
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function trackCard(track: Track): UiNode {
	const badge = durationLabel(track.durationSeconds);
	return {
		type: 'mediaCard',
		title: track.title,
		meta: track.artist,
		image: track.coverUrl ?? '',
		shape: 'poster',
		...(badge ? { badge } : {}),
		action: { type: 'session', sessionId: track.id }
	};
}

function grid(cards: UiNode[], title?: string): UiNode {
	return { type: 'container', direction: 'row', wrap: true, title, children: cards };
}

function statusMessage(text: string, retry?: string): UiNode {
	return {
		type: 'container',
		direction: 'column',
		center: true,
		children: [
			{ type: 'text', value: text, variant: 'headline' },
			...(retry
				? [{ type: 'button', label: 'Try again', size: 'lg', onSelect: retry } as UiNode]
				: [])
		]
	};
}

function pending(key: string, retry: string): UiNode {
	return failed.has(key) ? statusMessage(EMPTY_ERROR, retry) : { type: 'spinner' };
}

// The device-code prompt: a code to read out, a link sent to the phone once
// (the host's own openOnPhone action, the phone asks before opening).
function signInView(): UiNode {
	const code = signInCode;
	if (!code) {
		return {
			type: 'container',
			direction: 'column',
			center: true,
			panel: true,
			children: [
				{ type: 'text', value: 'Sign in to TIDAL', variant: 'headline' },
				{ type: 'text', value: 'Your favorites, search and streams', variant: 'headline' },
				{ type: 'button', label: 'Sign in', variant: 'solid', size: 'lg', onSelect: 'signIn' }
			]
		};
	}
	const label =
		code.status === 'pending'
			? 'Waiting for you to finish signing in…'
			: code.status === 'expired'
				? 'The code ran out. Start again.'
				: (code.message ?? 'Signing in failed. Start again.');
	return {
		type: 'container',
		direction: 'column',
		center: true,
		panel: true,
		children: [
			{ type: 'text', value: 'Sign in to TIDAL', variant: 'headline' },
			{ type: 'text', value: `Go to ${code.verificationUrl} and enter`, variant: 'headline' },
			{ type: 'text', value: code.userCode, variant: 'display' },
			{ type: 'text', value: label, variant: 'headline' },
			{
				type: 'button',
				label: 'Open on your phone',
				variant: 'solid',
				size: 'lg',
				action: { type: 'openOnPhone', url: code.verificationUrl }
			}
		]
	};
}

function favoritesView(): UiNode {
	if (!favorites) return pending('home', 'nav:home');
	if (favorites.length === 0) return statusMessage('No favorite tracks yet. Add some in the TIDAL app.');
	return grid(favorites.map(trackCard), 'Your favorite tracks');
}

function albumView(open: NonNullable<typeof openAlbum>): UiNode {
	const tracks = open.tracks;
	const body = !tracks
		? pending(`album:${open.id}`, `album:${open.id}`)
		: tracks.length === 0
			? statusMessage('No tracks on this album.')
			: grid(tracks.map(trackCard), open.title);
	return {
		type: 'container',
		direction: 'column',
		children: [
			{
				type: 'container',
				direction: 'row',
				children: [
					{ type: 'button', label: 'Back', icon: 'arrow-left', variant: 'soft', size: 'md', onSelect: 'back' }
				]
			},
			body
		]
	};
}

function searchView(): UiNode {
	if (!searchState) return statusMessage('Type something to search.');
	const { query, results } = searchState;
	if (!results) return pending('search', 'retrySearch');
	if (results.length === 0) return statusMessage(`No results for "${query}".`);
	return grid(results.map(trackCard), `Results for "${query}"`);
}

function mainView(): UiNode {
	if (!isSignedIn()) return signInView();
	if (openAlbum) return albumView(openAlbum);
	if (searchState) return searchView();
	return favoritesView();
}

function sidebar(): UiNode {
	if (!isSignedIn()) {
		return { type: 'container', direction: 'column', width: SIDEBAR_WIDTH, sticky: true, children: [] };
	}
	return {
		type: 'container',
		direction: 'column',
		width: SIDEBAR_WIDTH,
		sticky: true,
		justify: 'between',
		children: [
			{
				type: 'container',
				direction: 'column',
				children: [
					{
						type: 'textInput',
						label: 'Search',
						placeholder: 'Search tracks',
						search: true,
						onInput: 'typing',
						onSubmit: 'search'
					},
					{
						type: 'button',
						label: 'Favorites',
						variant: 'nav',
						icon: 'home',
						selected: !searchState && !openAlbum,
						onSelect: 'nav:home'
					}
				]
			},
			{
				type: 'container',
				direction: 'column',
				children: [
					{ type: 'text', value: 'Signed in', variant: 'title' },
					{ type: 'button', label: 'Sign out', variant: 'nav', icon: 'log-out', onSelect: 'signOut' }
				]
			}
		]
	};
}

function publishScreen() {
	app.publishScreen({
		screenId: SCREEN_ID,
		root: {
			type: 'container',
			direction: 'row',
			alignStart: true,
			children: [sidebar(), { type: 'container', direction: 'column', grow: true, children: [mainView()] }]
		}
	});
}

function trackToCard(track: Track): HomeCard {
	return {
		kind: 'suggestion',
		id: track.id,
		title: track.title,
		meta: `${track.artist} · TIDAL`,
		image: track.coverUrl ?? '',
		action: { type: 'session', sessionId: track.id }
	};
}

function publishDashboard() {
	app.publishDashboard({ cards: (favorites ?? []).slice(0, DASHBOARD_CARDS).map(trackToCard) });
}

// --- loading -------------------------------------------------------------

async function load(key: string, run: () => Promise<void>) {
	failed.delete(key);
	try {
		await run();
	} catch (err) {
		failed.add(key);
		log('error', `${key} failed: ${err instanceof Error ? err.message : String(err)}`);
	}
	publishScreen();
}

function loadFavorites() {
	return load('home', async () => {
		favorites = await favoriteTracks();
		publishDashboard();
	});
}

async function loadDashboard() {
	if (!favorites) await loadFavorites();
	else publishDashboard();
}

// --- events --------------------------------------------------------------

let typingTimer: ReturnType<typeof setTimeout> | undefined;

function textOf(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

async function runSearch(query: string) {
	const current: NonNullable<typeof searchState> = { query };
	searchState = current;
	openAlbum = undefined;
	failed.delete('search');
	publishScreen();
	try {
		current.results = await searchTracks(query);
	} catch (err) {
		if (searchState === current) failed.add('search');
		log('error', `search "${query}" failed: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (searchState === current) publishScreen();
}

function onTyping(value: unknown) {
	const text = textOf(value);
	clearTimeout(typingTimer);
	// Results follow the typing after a short pause, so each keystroke
	// doesn't start its own search.
	if (text.length >= 2) typingTimer = setTimeout(() => void runSearch(text), 400);
}

function onSearch(value: unknown) {
	clearTimeout(typingTimer);
	const text = textOf(value);
	if (text) void runSearch(text);
}

async function onOpenAlbum(id: string) {
	const track = [...(favorites ?? []), ...(searchState?.results ?? [])].find((entry) => entry.albumId === id);
	if (!track?.albumTitle) return;
	openAlbum = { id, title: track.albumTitle, coverUrl: track.coverUrl };
	failed.delete(`album:${id}`);
	publishScreen();
	await load(`album:${id}`, async () => {
		openAlbum = { id, title: track.albumTitle!, coverUrl: track.coverUrl, tracks: await albumTracks(id) };
	});
}

// The device login: show a code, send the link to the phone once and poll
// until TIDAL links it (RFC 8628, the SDK's initializeDeviceLogin flow).
async function onSignIn() {
	if (signInCode) return;
	if (CLIENT_ID.startsWith('your-tidal')) {
		signInCode = undefined;
		publishScreen();
		log('error', NOT_CONFIGURED);
		return;
	}
	try {
		const code = await beginDeviceCode();
		signInCode = { ...code, status: 'pending' };
		app.openOnPhone(code.verificationUrl);
		publishScreen();
		while (Date.now() < code.expiresAt) {
			await new Promise((resolve) => setTimeout(resolve, code.interval * 1000));
			const result = await pollForTokens(code);
			if (result.tokens) {
				signInCode = undefined;
				await loadSession();
				favorites = undefined;
				openAlbum = undefined;
				searchState = undefined;
				publishScreen();
				await loadFavorites();
				return;
			}
			if (result.status !== 'pending') {
				signInCode = { ...code, status: result.status, message: result.message };
				publishScreen();
				return;
			}
		}
		signInCode = { ...code, status: 'expired' };
	} catch (err) {
		log('error', `sign-in failed: ${err instanceof Error ? err.message : String(err)}`);
		signInCode = undefined;
	}
	publishScreen();
}

async function onSignOut() {
	await signOut();
	favorites = undefined;
	openAlbum = undefined;
	searchState = undefined;
	publishScreen();
}

function routeUiEvent(eventId: string, value: unknown) {
	if (eventId === 'typing') return onTyping(value);
	if (eventId === 'search') return onSearch(value);
	if (eventId === 'retrySearch') return searchState && void runSearch(searchState.query);
	if (eventId === 'signIn') return void onSignIn();
	if (eventId === 'signOut') return void onSignOut();
	if (eventId === 'back') {
		openAlbum = undefined;
		publishScreen();
		return;
	}
	if (eventId === 'nav:home') {
		openAlbum = undefined;
		searchState = undefined;
		publishScreen();
		return void loadFavorites();
	}
	const album = /^album:(.+)$/.exec(eventId);
	if (album) void onOpenAlbum(album[1]);
}

// --- protocol ------------------------------------------------------------

let activated = false;

const app = defineApp(() => ({
	onActivate() {
		activated = true;
		return loadSession().then(() => {
			publishScreen();
			if (isSignedIn()) return loadFavorites();
		});
	},

	// The catalog is in the account's language already; the next publish
	// would pick a locale up anyway, so this just repaints.
	onLocale() {
		if (activated) publishScreen();
	},

	// The favorites go stale as the account changes, reload them on refresh.
	onRefreshDashboard() {
		if (activated && isSignedIn()) void loadDashboard();
	},

	onUiEvent(event) {
		if (event.screenId === SCREEN_ID) routeUiEvent(event.eventId, event.value);
	},

	// The sessionId is the track id the card was built from; the playback
	// endpoint decides the stream. Only the LOW quality tier is unencrypted
	// (an AAC stream); the lossless tiers are DRM protected and stay where
	// they are.
	resolveStream: async ({ sessionId }) => {
		const stream = await playback(sessionId);
		if (!stream.streamUrl) {
			throw new Error('TIDAL serves no unencrypted stream for this track.');
		}
		return {
			videoUrl: stream.streamUrl,
			vcodec: 'unknown',
			videoContainer: 'hls',
			title: 'TIDAL',
			// The stream carries its own; the player measures what plays.
			duration: 0,
			controls: { subtitles: false, quality: false }
		};
	}
}));
