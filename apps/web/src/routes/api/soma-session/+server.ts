import { env } from 'cloudflare:workers';
import { type RequestEvent } from '@sveltejs/kit';
import {
	newSessionKey,
	openSession,
	parseConnection,
	sealSession,
	sessionCookie,
	sessionID,
	sessionSeconds,
	validSessionKey
} from '#lib/server/soma-session.ts';

const cookieOptions = { path: '/', httpOnly: true, secure: true, sameSite: 'strict' } as const;
const headers = { 'cache-control': 'no-store' };
const empty = (status: number) => new Response(null, { status, headers });

async function storeFor(event: RequestEvent, key: string) {
	const namespace = env.IRIS_SESSIONS;
	if (!namespace) throw new Error('Session storage unavailable');
	return namespace.getByName(await sessionID(key));
}

function allowed(event: RequestEvent) {
	return event.request.headers.get('origin') === event.url.origin;
}

export async function PUT(event: RequestEvent) {
	if (!allowed(event)) return empty(403);
	if (event.request.headers.get('content-type') !== 'application/json') return empty(415);
	let connection;
	try {
		const reader = event.request.body?.getReader();
		if (!reader) return empty(400);
		let length = 0;
		const decoder = new TextDecoder();
		let body = '';
		try {
			for (;;) {
				const chunk = await reader.read();
				if (chunk.done) break;
				length += chunk.value.byteLength;
				if (length > 4096) {
					await reader.cancel();
					return empty(413);
				}
				body += decoder.decode(chunk.value, { stream: true });
			}
		} finally {
			reader.releaseLock();
		}
		connection = parseConnection(JSON.parse(body + decoder.decode()));
	} catch {
		return empty(400);
	}
	try {
		const key = newSessionKey();
		const session = await sealSession(key, connection, Date.now());
		const store = await storeFor(event, key);
		await store.store(session);
		const previous = event.cookies.get(sessionCookie);
		if (validSessionKey(previous)) await (await storeFor(event, previous)).clear();
		event.cookies.set(sessionCookie, key, { ...cookieOptions, maxAge: sessionSeconds });
		return Response.json({ expires: session.expires }, { headers });
	} catch {
		return empty(503);
	}
}

export async function POST(event: RequestEvent) {
	if (!allowed(event)) return empty(403);
	const key = event.cookies.get(sessionCookie);
	if (!validSessionKey(key)) return empty(204);
	try {
		const stored = await (await storeFor(event, key)).read();
		const connection = stored && (await openSession(key, stored, Date.now()));
		if (!connection) {
			event.cookies.delete(sessionCookie, cookieOptions);
			return empty(204);
		}
		return Response.json({ connection, expires: stored.expires }, { headers });
	} catch {
		return empty(503);
	}
}

export async function DELETE(event: RequestEvent) {
	if (!allowed(event)) return empty(403);
	const key = event.cookies.get(sessionCookie);
	try {
		if (validSessionKey(key)) await (await storeFor(event, key)).clear();
		event.cookies.delete(sessionCookie, cookieOptions);
		return empty(204);
	} catch {
		return empty(503);
	}
}
