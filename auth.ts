// Sign-in with TIDAL's device login, the one its official SDKs offer for
// devices with limited input (initializeDeviceLogin / finalizeDeviceLogin):
// the TV shows a code, the person enters it at link.tidal.com on their phone,
// and the app polls the token endpoint until TIDAL links the code. The
// endpoints follow the SDK's documented base https://auth.tidal.com/v1 and
// the OAuth device grant (RFC 8628).
//
// A device login needs a registered developer app (free at developer.tidal.com,
// see config.ts); the client pair is the app owner's, not a shared one.
//
// The tokens live in the storage volume, so the session is per profile and
// survives restarts. Nothing else about the account is stored; everything
// personal is read from live responses.
import { readFile, rm, writeFile } from 'node:fs/promises';
import { storagePath } from '@pivi/sdk/storage';
import { CLIENT_ID, CLIENT_SECRET } from './config';

const AUTHORIZE_URL = 'https://auth.tidal.com/v1/oauth2/device_authorization';
const TOKEN_URL = 'https://auth.tidal.com/v1/oauth2/token';
// Read access to the account's data, as the SDK's device login documents.
const SCOPES = 'r_usr';
const FILE = storagePath('tidal-auth.json');

export type Tokens = {
	accessToken: string;
	refreshToken?: string;
	// Epoch ms when the access token expires.
	expiresAt: number;
	// TIDAL's user id, part of the token grant.
	userId?: string;
};

export type DeviceCode = {
	deviceCode: string;
	userCode: string;
	verificationUrl: string;
	// Seconds the poller waits between attempts.
	interval: number;
	// Epoch ms when the code expires.
	expiresAt: number;
};

let tokens: Tokens | undefined;
let refreshRequest: Promise<string> | undefined;

async function save(next: Tokens | undefined) {
	tokens = next;
	try {
		if (next) await writeFile(FILE, JSON.stringify(next), { mode: 0o600 });
		else await rm(FILE, { force: true });
	} catch {
		// Without storage the session just doesn't survive a restart.
	}
}

/** Restores the profile's session, call before anything checks isSignedIn. */
export async function loadSession() {
	try {
		const parsed = JSON.parse(await readFile(FILE, 'utf8')) as Tokens;
		if (typeof parsed.accessToken === 'string') tokens = parsed;
	} catch {
		tokens = undefined;
	}
}

export function isSignedIn(): boolean {
	return !!tokens;
}

export function currentUserId(): string | undefined {
	return tokens?.userId;
}

/** Asks the account service for a fresh device code to show on the TV. */
export async function beginDeviceCode(): Promise<DeviceCode> {
	const response = await fetch(AUTHORIZE_URL, {
		method: 'POST',
		headers: {
			'content-type': 'application/x-www-form-urlencoded',
			authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`
		},
		body: new URLSearchParams({ client_id: CLIENT_ID, scope: SCOPES }),
		signal: AbortSignal.timeout(10_000)
	});
	if (!response.ok) throw new Error(`TIDAL answered ${response.status}`);
	const body = (await response.json()) as {
		deviceCode: string;
		userCode: string;
		verificationUri: string;
		verificationUriComplete?: string;
		interval: number;
		expiresIn: number;
	};
	return {
		deviceCode: body.deviceCode,
		userCode: body.userCode,
		verificationUrl: body.verificationUriComplete ?? body.verificationUri,
		interval: body.interval || 5,
		expiresAt: Date.now() + body.expiresIn * 1000
	};
}

export type PollStatus = 'pending' | 'expired' | 'error';

export function pollStatusOf(body: { status?: number; error?: string; error_description?: string }): {
	status: PollStatus;
	message?: string;
} {
	switch (body.status) {
		case 403:
		case 401:
			return { status: 'pending' };
		case 404:
		case 410:
			return { status: 'expired' };
		default:
			return { status: 'error', message: body.error_description ?? body.error ?? 'Signing in failed.' };
	}
}

/** One poll of the token endpoint for a device code. */
export async function pollForTokens(code: DeviceCode): Promise<{ status: PollStatus; tokens?: Tokens; message?: string }> {
	const response = await fetch(TOKEN_URL, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			client_id: CLIENT_ID,
			scope: SCOPES,
			device_code: code.deviceCode,
			grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
		}),
		signal: AbortSignal.timeout(10_000)
	});
	const body = (await response.json()) as {
		access_token?: string;
		refresh_token?: string;
		expires_in?: number;
		user?: { id?: string; uid?: string };
		error?: string;
		error_description?: string;
		status?: number;
	};
	if (response.ok && body.access_token) {
		const next: Tokens = {
			accessToken: body.access_token,
			refreshToken: body.refresh_token,
			expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 - 60_000,
			userId: body.user?.id ?? body.user?.uid
		};
		await save(next);
		return { status: 'pending', tokens: next };
	}
	return pollStatusOf(body);
}

async function refresh(refreshToken: string): Promise<string> {
	const response = await fetch(TOKEN_URL, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			client_id: CLIENT_ID,
			client_secret: CLIENT_SECRET,
			refresh_token: refreshToken,
			grant_type: 'refresh_token'
		}),
		signal: AbortSignal.timeout(10_000)
	});
	const body = (await response.json()) as {
		access_token?: string;
		refresh_token?: string;
		expires_in?: number;
		user?: { id?: string; uid?: string };
		error?: string;
	};
	// A definitive refusal clears the session; a network error keeps it for
	// the next call to try again.
	if (response.status === 400 || response.status === 401) {
		await save(undefined);
		throw new Error(body.error === 'invalid_grant' ? 'The sign-in was revoked.' : 'Signing in again is needed.');
	}
	if (!response.ok || !body.access_token) throw new Error(`TIDAL answered ${response.status}`);
	const next: Tokens = {
		accessToken: body.access_token,
		refreshToken: body.refresh_token ?? refreshToken,
		expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 - 60_000,
		userId: body.user?.id ?? body.user?.uid
	};
	await save(next);
	return next.accessToken;
}

/** A valid access token, refreshed when the stored one ran out. */
export async function accessToken(): Promise<string> {
	if (!tokens) throw new Error('Nobody is signed in');
	if (Date.now() < tokens.expiresAt) return tokens.accessToken;
	if (!tokens.refreshToken) throw new Error('Signing in again is needed.');
	refreshRequest ??= refresh(tokens.refreshToken).finally(() => (refreshRequest = undefined));
	return refreshRequest;
}

export async function signOut() {
	await save(undefined);
}
