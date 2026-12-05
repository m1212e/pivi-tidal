// TIDAL's documented developer API: the catalog at openapi.tidal.com/v2, a
// JSON:API service (search, albums, tracks, the account's favorites), and
// playback at listen.tidal.com/v1, the stream endpoint the older app API
// exposed and streamrip still uses. Both need the user token from auth.ts.
//
// Everything here follows the shapes the developer documentation publishes;
// the catalog is stable and documented, while the playback endpoint is the
// undocumented half — it answers an unencrypted AAC stream for the LOW
// quality, which pivi's player can play, and nothing for the lossless tiers
// (those are DRM protected). Playback failures surface as the player's own
// error, see AGENTS.md.
import { accessToken, currentUserId } from './auth';

export class ApiError extends Error {}

const CATALOG = 'https://openapi.tidal.com/v2';
const PLAYBACK = 'https://listen.tidal.com/v1';
// The catalog keys itself by country; the account's profile carries it.
let countryCode = 'US';

export type Track = {
	id: string;
	title: string;
	artist: string;
	albumId?: string;
	albumTitle?: string;
	coverUrl?: string;
	durationSeconds: number;
};

type JsonApiResource = {
	id?: string;
	type?: string;
	attributes?: Record<string, unknown>;
	relationships?: Record<string, { data?: { id?: string; type?: string }[] }>;
};

type JsonApiDoc = {
	data?: JsonApiResource | JsonApiResource[];
	included?: JsonApiResource[];
};

function attr(resource: JsonApiResource, key: string): string | undefined {
	const value = resource.attributes?.[key];
	return typeof value === 'string' ? value : undefined;
}

// TIDAL's image ids are hex paths; resources.tidal.com serves them at any
// square size.
export function coverUrlOf(coverId: string | undefined, size = 640): string | undefined {
	if (!coverId) return undefined;
	const parts = coverId.match(/.{1,2}/g) ?? [];
	return `https://resources.tidal.com/images/${parts.join('/')}/${size}x${size}.jpg`;
}

function trackOf(doc: JsonApiDoc, track: JsonApiResource): Track {
	const artist = (doc.included ?? []).find((entry) => entry.type === 'artists' && entry.id === track.relationships?.artists?.data?.[0]?.id);
	const album = (doc.included ?? []).find((entry) => entry.type === 'albums' && entry.id === track.relationships?.albums?.data?.[0]?.id);
	const albumAttributes = album?.attributes;
	return {
		id: track.id ?? '',
		title: attr(track, 'title') ?? '',
		artist: attr(artist ?? {}, 'name') ?? '',
		albumId: album?.id,
		albumTitle: typeof albumAttributes?.['title'] === 'string' ? albumAttributes['title'] : undefined,
		coverUrl: coverUrlOf(typeof albumAttributes?.['cover'] === 'string' ? albumAttributes['cover'] : undefined),
		durationSeconds: Math.round(Number(track.attributes?.['durationSeconds'] ?? 0))
	};
}

async function call<T>(path: string, params: Record<string, string> = {}): Promise<T> {
	const query = new URLSearchParams({ countryCode, ...params });
	const response = await fetch(`${CATALOG}${path}?${query}`, {
		headers: { authorization: `Bearer ${await accessToken()}`, accept: 'application/vnd.api+json' },
		signal: AbortSignal.timeout(15_000)
	});
	if (!response.ok) throw new ApiError(`TIDAL answered ${response.status}`);
	return (await response.json()) as T;
}

/** The account's country, read once after sign-in. */
export async function loadProfile() {
	const doc = await call<JsonApiDoc>(`/users/${currentUserId() ?? 'me'}`);
	const country = attr((Array.isArray(doc.data) ? doc.data[0] : doc.data) ?? {}, 'countryCode');
	if (country) countryCode = country;
}

export async function favoriteTracks(): Promise<Track[]> {
	const doc = await call<JsonApiDoc>(`/users/${currentUserId() ?? 'me'}/favorites/tracks`, { include: 'artists,albums' });
	const data = Array.isArray(doc.data) ? doc.data : [];
	return data.map((entry) => trackOf(doc, entry));
}

export async function searchTracks(query: string): Promise<Track[]> {
	const doc = await call<JsonApiDoc>('/searchResults', {
		query,
		include: 'artists,albums'
	});
	const data = Array.isArray(doc.data) ? doc.data : [doc.data].filter(Boolean);
	const tracks = (doc.included ?? []).filter((entry) => entry.type === 'tracks');
	return tracks.map((track) => trackOf({ ...doc, data: track }, track)).filter((track) => !!track.id);
}

export async function albumTracks(albumId: string): Promise<Track[]> {
	const doc = await call<JsonApiDoc>(`/albums/${albumId}/items`, { include: 'artists,albums' });
	const data = Array.isArray(doc.data) ? doc.data : [];
	// The items relationship points at the tracks; the document carries them
	// in `included`.
	const tracksById = new Map((doc.included ?? []).filter((entry) => entry.type === 'tracks').map((track) => [track.id ?? '', track]));
	return data
		.map((item) => tracksById.get(item.relationships?.item?.data?.[0]?.id ?? item.id ?? ''))
		.filter((track): track is JsonApiResource => !!track)
		.map((track) => trackOf(doc, track));
}

export type Playback = {
	// An unencrypted AAC stream for the LOW quality tier, when TIDAL serves
	// one for the track.
	streamUrl?: string;
};

export async function playback(trackId: string): Promise<Playback> {
	const response = await fetch(`${PLAYBACK}/tracks/${trackId}/playbackinfo?audioquality=LOW&playbackmode=STREAM`, {
		headers: { authorization: `Bearer ${await accessToken()}`, accept: 'application/json' },
		signal: AbortSignal.timeout(15_000)
	});
	if (!response.ok) throw new ApiError(`TIDAL answered ${response.status}`);
	const body = (await response.json()) as { manifest?: string; streaming?: { manifest?: string } };
	// The manifest is a base64-encoded JSON blob with the stream's mime type
	// and URL.
	const encoded = body.manifest ?? body.streaming?.manifest;
	if (!encoded) return {};
	try {
		const manifest = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as {
			mimeType?: string;
			urls?: { url?: string }[];
		};
		const url = manifest.urls?.[0]?.url;
		return url && manifest.mimeType === 'application/vnd.tidal.bts' ? { streamUrl: url } : {};
	} catch {
		return {};
	}
}
