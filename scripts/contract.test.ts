import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as core from '../packages/core/client.js';

const root = resolve(import.meta.dir, '..');
test('vendored contract generates the exact TypeScript consumed by the workspace', async () => {
  const { generateContract } = await import('../packages/core/contract/generate-core-contract.ts');
  const contract = JSON.parse(await readFile(resolve(root, 'packages/core/contract/core.json'), 'utf8'));
  const output = generateContract(contract);
  expect(core.CORE_CONTRACT_HASH).toBe(output.hash);
  expect(await readFile(resolve(root, 'packages/core/contract.generated.ts'), 'utf8')).toBe(output.typescript);
});
