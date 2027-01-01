import { dev } from '$app/env';

// SvelteKit registers a module worker, and browsers fetch those without cookies, so
// Cloudflare Access redirects the script and registration fails. Register a classic one.
if (!dev) navigator.serviceWorker?.register('/service-worker.js');
