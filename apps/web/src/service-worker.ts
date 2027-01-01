/// <reference lib="webworker" />
import { version } from '$app/env';
import { assets as files, immutable } from '$app/manifest';

const worker = globalThis as unknown as ServiceWorkerGlobalScope;
const cachePrefix = 'iris-workspace:';
const cacheName = cachePrefix + version;
const workspace = '/workspace';
const workspaceAssetVersion = '?v=' + encodeURIComponent(version);
const assets = new Set([
	...immutable.map(({ path }) => `/${path}`),
	...files
		.filter(({ path }) => path.startsWith('workspace-ui/'))
		.map(({ path }) => `/${path}${workspaceAssetVersion}`),
	...files.filter(({ path }) => path === 'favicon.svg').map(({ path }) => `/${path}`)
]);

worker.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(cacheName);
			try {
				// Access protects even the static app files. Cache only the canonical
				// shell and build assets, using the browser's existing Access session.
				const shell = await fetch(workspace, {
					cache: 'reload',
					credentials: 'same-origin',
					redirect: 'error'
				});
				if (!shell.ok || shell.headers.get('X-Iris-App-Version') !== version)
					throw new Error('The workspace shell and offline assets are from different releases.');
				await cache.addAll(
					[...assets].map(
						(url) =>
							new Request(new URL(url, worker.location.origin), {
								cache: 'reload',
								credentials: 'same-origin',
								redirect: 'error'
							})
					)
				);
				await cache.put(workspace, shell);
			} catch (error) {
				await caches.delete(cacheName);
				throw error;
			}
		})()
	);
});

worker.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			const keys = await caches.keys();
			await Promise.all(
				keys
					.filter((key) => key.startsWith(cachePrefix) && key !== cacheName)
					.map((key) => caches.delete(key))
			);
			await worker.clients.claim();
		})()
	);
});

worker.addEventListener('fetch', (event) => {
	const { request } = event;
	const url = new URL(request.url);
	if (request.method !== 'GET' || url.origin !== worker.location.origin) return;
	const key = url.pathname + url.search;
	if (request.mode === 'navigate' && (url.pathname === '/' || url.pathname === workspace)) {
		event.respondWith(
			fetch(request).catch(async (error: unknown) => {
				const shell = await (await caches.open(cacheName)).match(workspace);
				if (!shell) throw error;
				return url.pathname === workspace
					? shell
					: Response.redirect(new URL(workspace + url.search, url), 307);
			})
		);
	} else if (assets.has(key) && !request.headers.has('Authorization')) {
		event.respondWith(
			caches.open(cacheName).then(async (cache) => (await cache.match(key)) ?? fetch(request))
		);
	}
});
