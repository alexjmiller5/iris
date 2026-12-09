import { createHttpHub } from 'iris-core/client';
import type { HubConnection } from '../device-enrollment';

export const sessionCookie = '__Host-iris-soma';
export const sessionSeconds = 30 * 24 * 60 * 60;
const encode = new TextEncoder();
const hex = (bytes: Uint8Array) =>
	Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
export const validSessionKey = (key: unknown): key is string =>
	typeof key === 'string' && /^[a-f0-9]{64}$/.test(key);

export interface SealedSession {
	expires: number;
	iv: Uint8Array<ArrayBuffer>;
	ciphertext: ArrayBuffer;
}

export function newSessionKey() {
	return hex(crypto.getRandomValues(new Uint8Array(32)));
}

export async function sessionID(key: string) {
	return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encode.encode(key))));
}

function encryptionKey(key: string) {
	const bytes = Uint8Array.from(key.match(/.{2}/g)!, (byte) => Number.parseInt(byte, 16));
	return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export function parseConnection(input: unknown): HubConnection {
	if (!input || typeof input !== 'object') throw new Error('Invalid connection');
	const { endpoint, token } = input as Partial<HubConnection>;
	if (
		!endpoint ||
		!token ||
		typeof endpoint !== 'string' ||
		typeof token !== 'string' ||
		endpoint.length > 2048 ||
		token.length > 512
	)
		throw new Error('Invalid connection');
	return { endpoint: createHttpHub(endpoint, token, fetch).endpoint, token };
}

export async function sealSession(
	key: string,
	connection: HubConnection,
	now: number
): Promise<SealedSession> {
	const expires = now + sessionSeconds * 1000;
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ciphertext = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv, additionalData: encode.encode(String(expires)) },
		await encryptionKey(key),
		encode.encode(JSON.stringify(connection))
	);
	return { expires, iv, ciphertext };
}

export async function openSession(key: string, stored: SealedSession, now: number) {
	if (stored.expires <= now) return null;
	try {
		const bytes = await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: stored.iv, additionalData: encode.encode(String(stored.expires)) },
			await encryptionKey(key),
			stored.ciphertext
		);
		return parseConnection(JSON.parse(new TextDecoder().decode(bytes)));
	} catch {
		return null;
	}
}
