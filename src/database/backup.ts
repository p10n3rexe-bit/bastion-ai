import { backup } from 'node:sqlite';
import { mkdir, chmod } from 'node:fs/promises';
import { dirname } from 'node:path';
import { openStore } from './store.js';

export async function snapshot(db: ReturnType<typeof openStore>, output: string) {
  await mkdir(dirname(output), { recursive: true, mode: 0o700 });
  await backup(db, output);
  await chmod(output, 0o600);
}
