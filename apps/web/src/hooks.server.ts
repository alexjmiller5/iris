import { redirect } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { dev, version } from '$app/env';

// http → https at the Worker, so it holds on any domain with no zone config.
// (Cloudflare's "Always Use HTTPS" zone setting is off by default.)
export const handle: Handle = async ({ event, resolve }) => {
	const url = event.url;
	if (!dev && url.protocol === 'http:' && url.hostname !== 'localhost') {
		redirect(301, `https://${url.host}${url.pathname}${url.search}`, { external: true });
	}
	const response = await resolve(event);
	if (url.pathname === '/workspace') response.headers.set('X-Iris-App-Version', version);
	// Baseline security headers on server-rendered responses (static assets
	// bypass the Worker). CSP stays a per-site decision.
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
	return response;
};
