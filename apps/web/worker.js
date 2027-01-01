// SvelteKit generates this handler during the web build.
import app from './.svelte-kit/cloudflare/worker/index.js';

export { IrisSession } from './src/lib/server/iris-session-object';

export default {
	async fetch(request, env, context) {
		if (new URL(request.url).pathname.startsWith('/_app/immutable/')) {
			const asset = await env.ASSETS.fetch(request);
			if (asset.ok) return asset;

			// A brief 404 during a deploy must not inherit the asset's year-long cache policy.
			const response = new Response(asset.body, asset);
			response.headers.set('Cache-Control', 'no-store');
			return response;
		}
		return app.fetch(request, env, context);
	}
};
