import type { HubConnection } from './device-enrollment';

export const resourceTables = { document: 'documents', attachment: 'files' } as const;
export type ResourceType = keyof typeof resourceTables;
export const resourceFields = {
	document: { title: 'text', body: 'markdown', draft_key: 'text' },
	attachment: { title: 'text', file_key: 'text', size: 'int' }
} as const;

export function resourceType(
	property?: { type?: string | null; ref_table?: string | null } | null
): ResourceType | undefined {
	if (property?.type !== 'multi_ref') return;
	if (property.ref_table === resourceTables.document) return 'document';
	if (property.ref_table === resourceTables.attachment) return 'attachment';
}

export function resourceIds(value: unknown): string[] {
	const ids = typeof value === 'string' ? JSON.parse(value) : (value ?? []);
	if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !id))
		throw new Error('This property contains invalid document or file references.');
	return [...new Set(ids)];
}

const maxFileBytes = 25 * 1024 * 1024;
function fileKey(id: string) {
	if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('Invalid file ID.');
	return 'iris-files/' + id;
}
function fileURL(connection: HubConnection, key: string) {
	return connection.endpoint.replace(/\/$/, '') + '/v1/files/' + key;
}

export async function transferFile(
	connection: HubConnection,
	id: string,
	file: File,
	request: typeof fetch = fetch
) {
	if (file.size > maxFileBytes) throw new Error('Choose a file up to 25 MB.');
	const key = fileKey(id);
	const digest = Array.from(
		new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())),
		(byte) => byte.toString(16).padStart(2, '0')
	).join('');
	const response = await request(fileURL(connection, key), {
		method: 'PUT',
		headers: {
			Authorization: 'Bearer ' + connection.token,
			'If-None-Match': '*',
			'Content-Type': 'application/octet-stream',
			'X-Content-SHA256': digest
		},
		body: file,
		redirect: 'error'
	});
	if (response.status === 412) {
		const stored = await request(fileURL(connection, key), {
			method: 'HEAD',
			headers: { Authorization: 'Bearer ' + connection.token },
			redirect: 'error'
		});
		if (
			stored.ok &&
			stored.headers.get('Content-Length') === String(file.size) &&
			stored.headers.get('X-Content-SHA256') === digest
		)
			return key;
		throw new Error('Could not verify the retained upload.');
	}
	if (response.status !== 201) throw new Error('File upload failed (' + response.status + ').');
	const raw: unknown = await response.json();
	if (!raw || typeof raw !== 'object') throw new Error('Could not verify the file upload.');
	const receipt = raw as Record<string, unknown>;
	if (receipt.key !== key || receipt.bytes !== file.size || receipt.sha256 !== digest)
		throw new Error('Could not verify the file upload.');
	return key;
}

export async function readFile(connection: HubConnection, key: unknown, size: unknown) {
	if (
		typeof key !== 'string' ||
		!/^iris-files\/[a-f0-9]{32}$/.test(key) ||
		typeof size !== 'number' ||
		size < 0 ||
		size > maxFileBytes
	)
		throw new Error('Invalid file reference.');
	const response = await fetch(fileURL(connection, key), {
		headers: { Authorization: 'Bearer ' + connection.token },
		redirect: 'error'
	});
	if (!response.ok) throw new Error('File download failed (' + response.status + ').');
	if (response.headers.get('Content-Length') !== String(size))
		throw new Error('Could not verify the file size.');
	const bytes = await response.blob();
	if (bytes.size !== size) throw new Error('Could not verify the file download.');
	return new Blob([bytes], { type: 'application/octet-stream' });
}
