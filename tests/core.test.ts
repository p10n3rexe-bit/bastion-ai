import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openStore } from '../src/database/store.js';
import { snapshot } from '../src/database/backup.js';
import { WorkQueue } from '../src/services/queue/queue.js';
import { MockProvider } from '../src/providers/providers.js';
import { Accounts } from '../src/admin/accounts.js';
import { Vault } from '../src/security/vault.js';
import { Prompts, supply } from '../src/services/prompts/prompts.js';

it('keeps 20 virtual users isolated under a bounded mock load', async () => {
  const mock = new MockProvider();
  const queue = new WorkQueue(3);
  let peak = 0;
  let active = 0;
  const users = Array.from({length:20},(_,i) => i + 1);
  const responses = await Promise.all(users.map(owner => queue.run(owner, async signal => {
    peak = Math.max(peak,++active);
    try {
      await new Promise(resolve => setTimeout(resolve,5));
      let result = '';
      for await (const part of mock.stream({
        owner, model:'mock', instructions:'', messages:[{role:'user',content:'private-' + owner + '-end'}],signal,
      })) result += part;
      return result;
    } finally { active--; }
  })));
  expect(peak).toBe(3);
  for (const owner of users) {
    expect(responses[owner - 1]).toContain('private-' + owner + '-end');
    for (const other of users.filter(id => id !== owner)) expect(responses[owner - 1]).not.toContain('private-' + other + '-end');
  }
  await queue.drain();
  expect(queue.size).toBe(0);
});

it('cancels a queued job and rejects a concurrent duplicate', async () => {
  const queue = new WorkQueue(1);
  let release!: () => void;
  const first = queue.run(1, () => new Promise<void>(resolve => { release = resolve; }));
  const next = queue.run(2, async () => { throw new Error('not cancelled'); });
  const result = expect(next).rejects.toMatchObject({name:'AbortError'});
  await expect(queue.run(2, async () => null)).rejects.toThrow('queue_busy');
  queue.cancel(2);
  release();
  await Promise.all([first,result]);
});

it('restores encrypted registrations and SQLite contents in a consistent snapshot', async () => {
  const dir = await mkdtemp(join(tmpdir(),'bastion-test-'));
  const source = openStore(join(dir,'app.sqlite'));
  const vault = new Vault(Buffer.alloc(32,7).toString('base64'));
  const accounts = new Accounts(source,vault);
  const credentials = (client: string, subject: string) => ({
    client,subject,expires:Date.now()+3600000, idToken:'proof',accessToken:'access-' + client,
    refreshToken:'secret-' + client,scopes:['chatgpt.tokens.use.direct','offline_access','resource.invoke'],
  });
  const host = accounts.hostId();
  try {
    source.prepare("INSERT INTO users (id,name,created,updated) VALUES (9,'Аня',1,1)").run();
    const first = accounts.save(9,credentials('test-app-one','subject'));
    const second = accounts.save(10,credentials('test-app-two','subject'));
    accounts.select(9,first);
    expect(() => accounts.select(9,second)).toThrow();
    expect(() => accounts.save(9,credentials('test-app-two','subject'))).toThrow('identity_mismatch');
    await expect(accounts.access(9,second)).rejects.toThrow('sign_in_required');
    expect(String(source.prepare('SELECT encrypted FROM accounts WHERE id=?').get(first)?.encrypted)).not.toContain('secret-test');
    await snapshot(source,join(dir,'restore.sqlite'));
    const restored = openStore(join(dir,'restore.sqlite'));
    try {
      const reopened = new Accounts(restored,vault);
      expect(reopened.hostId()).toBe(host);
      expect(reopened.active(9)).toBe(first);
      expect(await reopened.access(9,first)).toBe('access-test-app-one');
      expect(restored.prepare('SELECT name FROM users WHERE id=9').get()?.name).toBe('Аня');
    } finally { restored.close(); }
  } finally { source.close(); await rm(dir,{recursive:true,force:true}); }
});

it('edits prompt versions without executing injected variables', () => {
  const db = openStore(':memory:');
  try {
    const prompts = new Prompts(db);
    const before = prompts.master({name:'Normal'}).version;
    prompts.update('core/master','Привет {{name}}',1);
    expect(prompts.get('core/master')).toBe('Привет {{name}}');
    expect(prompts.master({name:'Normal'}).version).not.toBe(before);
    expect(supply('Привет {{name}}',{name:'{{ grade }}'})).toBe('Привет "{{ grade }}"');
    expect(() => prompts.update('core/master','{{ constructor }}',1)).toThrow('unknown_template_variable');
    expect(() => prompts.get('../.env')).toThrow('unknown_template');
  } finally { db.close(); }
});
