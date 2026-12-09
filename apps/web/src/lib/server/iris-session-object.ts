import { DurableObject } from 'cloudflare:workers';
import type { SealedSession } from './soma-session';

export class IrisSession extends DurableObject {
	async store(session: SealedSession) {
		await this.ctx.storage.transaction(async (txn) => {
			await txn.setAlarm(session.expires);
			await txn.put('session', session);
		});
	}

	read() {
		return this.ctx.storage.get<SealedSession>('session');
	}

	async clear() {
		await this.ctx.storage.deleteAll();
		await this.ctx.storage.deleteAlarm();
	}

	alarm() {
		return this.clear();
	}
}
