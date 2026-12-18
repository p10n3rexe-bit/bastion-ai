import { Bot } from 'grammy';
import type { AddressInfo } from 'node:net';
import type { UserFromGetMe } from 'grammy/types';
import pino from 'pino';
import { expect, it, vi } from 'vitest';
import { createWebServer } from '../src/server.ts';
import { readWebConfig } from '../src/config.ts';
import { installBot } from '../../src/bot/bot.js';
import { configuration } from '../../src/config/env.js';
import { openStore } from '../../src/database/store.js';
import { MockProvider } from '../../src/providers/providers.js';
import { Renderer } from '../../src/services/rendering/render.js';
import { WorkQueue } from '../../src/services/queue/queue.js';

it('serves HTML while the existing bot is busy, with no site dependency on its provider',async () => {
  const web = createWebServer(readWebConfig({}));
  await new Promise<void>(resolve=>web.listen(0,'127.0.0.1',resolve));
  const origin = 'http://127.0.0.1:' + (web.address() as AddressInfo).port;
  const db = openStore(':memory:');
  const botInfo = {id:123,is_bot:true,first_name:'Bastion',username:'Bastion_test_bot'} as UserFromGetMe;
  const bot = new Bot('123:local_test',{botInfo});
  let id = 200;
  bot.api.config.use(async (_previous,method,payload)=>({
    ok:true,
    result:method === 'sendMessage' ? {message_id: ++id,date:1,chat:{id:(payload as {chat_id:number}).chat_id,type:'private'}}
      : true,
  }) as never);
  const mock = new MockProvider();
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve=>entered=resolve);
  const held = new Promise<void>(resolve=>release=resolve);
  const stream = vi.spyOn(mock,'stream').mockImplementation(async function* () {
    entered();
    await held;
    yield 'Локальная проверка';
  });
  const requests = new WorkQueue(3);
  const stop = installBot({
    bot,db,provider:mock,modelRules:[{id:'mock',label:'Mock'}],config:configuration({OWNER_TELEGRAM_ID:'1'}),
    rendering:new Renderer(),requests,renders:new WorkQueue(1),log:pino({level:'silent'}),
  });
  try {
    db.prepare('INSERT INTO users (id,name,stage,format,created,updated) VALUES (10,?,7,?,1,1)').run('Локальный профиль','text');
    await bot.handleUpdate({update_id:1,message:{
      message_id:2,date:1,chat:{id:10,type:'private',first_name:'Test'},from:{id:10,is_bot:false,first_name:'Test'},text:'x² − 5x + 6 = 0',
    }});
    await started;
    const loads = await Promise.all(Array.from({length:28},(_,index) => fetch(origin + (index%2 ? '/?lang=en' : '/status'))));
    expect(loads.every(response=>response.ok)).toBe(true);
    await Promise.all(loads.map(response=>response.text()));
    expect(stream).toHaveBeenCalledTimes(1);
    release();
    await requests.drain();
    expect(db.prepare('SELECT status FROM jobs WHERE owner=10').get()?.status).toBe('ok');
  } finally {
    release();
    await stop();
    await requests.drain();
    db.close();
    web.closeAllConnections();
    await new Promise<void>(resolve=>web.close(()=>resolve()));
  }
});
