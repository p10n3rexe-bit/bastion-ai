import { Bot } from 'grammy';
import type { Update, UserFromGetMe } from 'grammy/types';
import pino from 'pino';
import { expect, it } from 'vitest';
import { installBot } from '../src/bot/bot.js';
import { openStore } from '../src/database/store.js';
import { configuration } from '../src/config/env.js';
import { MockProvider } from '../src/providers/providers.js';
import { Renderer } from '../src/services/rendering/render.js';
import { WorkQueue } from '../src/services/queue/queue.js';
import { modelAllowlist, RestrictedProvider } from '../src/security/model-allowlist.js';

it('registers and isolates Telegram conversations and rejects forged commands and callbacks', async () => {
  const identity: UserFromGetMe = {
    id:999,is_bot:true,first_name:'Bastion',username:'BASTION_test_bot',can_join_groups:true,
    can_read_all_group_messages:false,supports_inline_queries:false,
    can_connect_to_business:false,has_main_web_app:false,
  };
  const bot = new Bot('999:local-test',{ botInfo:identity });
  const calls: { method:string; payload:Record<string,unknown> }[] = [];
  let sequence = 100;
  bot.api.config.use(async (_previous,method,payload) => {
    const data = payload as Record<string,unknown>;
    calls.push({method,payload:data});
    return {
      ok:true,
      result: method === 'sendMessage'
        ? { message_id: ++sequence, date:1, chat:{ id:data.chat_id,type:'private',first_name:'Tester' },text:data.text }
        : true,
    } as never;
  });
  const db = openStore(':memory:');
  const modelRules = modelAllowlist('[]','mock');
  const requestQueue = new WorkQueue(3);
  const provider = new RestrictedProvider(new MockProvider(),modelRules);
  installBot({
    bot,db,provider,modelRules,config:configuration({ OWNER_TELEGRAM_ID:'1' }),rendering:new Renderer(),
    requests:requestQueue,renders:new WorkQueue(1),log:pino({level:'silent'}),
  });
  function message(owner: number, text: string) {
    const command = text.startsWith('/');
    const update: Update = {
      update_id: ++sequence,
      message: { message_id:sequence,date:1,chat:{ id:owner,type:'private',first_name:'Tester' },
        from:{id:owner,is_bot:false,first_name:'Tester'},text,
        ...(command ? {entities:[{type:'bot_command',offset:0,length:text.split(' ')[0].length}]} : {}),
      },
    };
    return bot.handleUpdate(update);
  }
  function callback(owner: number, data: string) {
    const update: Update = {
      update_id:++sequence,callback_query:{ id:String(sequence),from:{id:owner,is_bot:false,first_name:'Tester'},
        chat_instance:String(owner),data,
        message:{ message_id:1,date:1,chat:{id:owner,type:'private',first_name:'Tester'},from:identity,text:'Bastion' },
      },
    };
    return bot.handleUpdate(update);
  }
  try {
    for (const owner of [1,2]) {
      await message(owner,'/start');
      expect(calls.at(-1)?.payload.text).toContain('Flash AI');
      await message(owner,'Profile ' + owner);
      await callback(owner,'regv:7');
      await message(owner,'Россия');
      await callback(owner,'regskip');
      await callback(owner,'regv:ru');
      await callback(owner,'regv:text');
      await callback(owner,'regv:brief');
      expect(db.prepare('SELECT stage FROM users WHERE id=?').get(owner)?.stage).toBe(7);
      await message(owner,'private material for user ' + owner);
    }
    await requestQueue.drain();
    const first = db.prepare('SELECT id FROM dialogs WHERE owner=1').get()!;
    const secret = db.prepare("SELECT id FROM messages WHERE dialog=? AND role='assistant'").get(first.id)!;
    const before = calls.length;
    await callback(2,'d:' + first.id);
    await callback(2,'a:retry:' + secret.id);
    await callback(2,'del:' + first.id);
    await callback(2,'adm:role:2');
    await callback(2,'adm:browser:start');
    await callback(2,'mode:high');
    await message(1,'/owner');
    expect(JSON.stringify(calls.at(-1)?.payload)).toContain('BASTION CONTROL OWNER EDITION');
    expect(JSON.stringify(calls.at(-1)?.payload)).toContain('adm:browser');
    await callback(1,'adm:roleq:2:1');
    const roleConfirm = JSON.stringify(calls.at(-1)?.payload).match(/adm:role:2:1:[a-f0-9]+/)?.[0];
    expect(roleConfirm).toBeTruthy();
    await callback(2,roleConfirm!);
    expect(db.prepare('SELECT role FROM users WHERE id=2').get()?.role).toBe('student');
    await callback(1,roleConfirm!);
    expect(db.prepare('SELECT role FROM users WHERE id=2').get()?.role).toBe('admin');
    await callback(1,'adm:grant:2:stats:1');
    await callback(1,'mode:extra');
    await message(1,'/exec cat .env');
    await requestQueue.drain();
    const dispatched = JSON.stringify(calls.slice(before));
    expect(dispatched).not.toContain('private material');
    expect(dispatched).toContain('Команда недоступна');
    expect(dispatched).not.toContain('"style":');
    expect(db.prepare('SELECT owner FROM dialogs WHERE id=?').get(first.id)?.owner).toBe(1);
    expect(db.prepare('SELECT mode FROM users WHERE id=2').get()?.mode).toBe('instant');
    expect(db.prepare('SELECT mode FROM users WHERE id=1').get()?.mode).toBe('instant');
    expect(db.prepare('SELECT count(*) AS n FROM jobs').get()?.n).toBe(2);
  } finally { db.close(); }
});
