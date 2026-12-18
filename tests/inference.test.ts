import { Bot } from 'grammy';
import type { Update, UserFromGetMe } from 'grammy/types';
import pino from 'pino';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { installBot } from '../src/bot/bot.js';
import { configuration } from '../src/config/env.js';
import { openStore } from '../src/database/store.js';
import { ChatGPTPlanProvider, DisabledProvider, MockProvider, ProviderError, type AIProvider, type Request } from '../src/providers/providers.js';
import { Accounts } from '../src/admin/accounts.js';
import { Vault } from '../src/security/vault.js';
import { modelAllowlist, RestrictedProvider } from '../src/security/model-allowlist.js';
import { InferenceQueue } from '../src/services/queue/inference.js';
import { WorkQueue } from '../src/services/queue/queue.js';
import { Renderer } from '../src/services/rendering/render.js';

const identity: UserFromGetMe = {
  id:9999,is_bot:true,first_name:'Flash AI',username:'flash_test_bot',can_join_groups:true,
  can_read_all_group_messages:true,supports_inline_queries:false,
  can_connect_to_business:false,has_main_web_app:false,
};
const note = (id: number) => '[private-memory-' + id + ']';
const question = (id: number) => '[private-question-' + id + ']';

function harness(limit = 5, upstream: AIProvider = new MockProvider(), path = ':memory:', localSignIn = false) {
  const bot = new Bot('9999:local',{botInfo:identity});
  const db = openStore(path);
  const work = new WorkQueue(limit,Infinity);
  const out: { chat: number; text: string; data?: string }[] = [];
  let sequence = 100;
  bot.api.config.use(async (_prev,method,payload) => {
    const data = payload as { chat_id:number; text:string; reply_markup?:unknown };
    if (method === 'sendMessage' || method === 'editMessageText') {
      out.push({chat:data.chat_id,text:data.text,data:JSON.stringify(data.reply_markup)});
      return {ok:true,result:{message_id:++sequence,date:1,chat:{id:data.chat_id,type:'private',first_name:'Test'},text:data.text}} as never;
    }
    return {ok:true,result:true} as never;
  });
  const modelRules = modelAllowlist('[]','mock');
  const key = Buffer.alloc(32,7).toString('base64');
  const accounts = localSignIn ? new Accounts(db,new Vault(key)) : undefined;
  const config = configuration({OWNER_TELEGRAM_ID:'1',...(localSignIn && {
    PLAN_USAGE_ENABLED:'true',PLAN_LOCAL_SIGNIN_ENABLED:'true',ENCRYPTION_KEY:key,
  })});
  const stop = installBot({
    config,accounts,bot,db,provider:new RestrictedProvider(upstream,modelRules),modelRules,
    rendering:new Renderer(),requests:work,renders:new WorkQueue(1),log:pino({level:'silent'}),
  });
  stop.resumeRequests();
  function record(id: number) {
    db.prepare("INSERT INTO users(id,name,grade,country,curriculum,stage,format,created,updated) VALUES (?, ?,7,'Россия','Тест',7,'text',1,1)")
      .run(id,'Student ' + id);
  }
  function message(owner: number, text: string, chat = owner, id = ++sequence) {
    const update: Update = {
      update_id:++sequence,message:{
        message_id:id,date:1,chat:chat === owner ? {id:chat,type:'private',first_name:'Test'} : {id:chat,type:'supergroup',title:'Test'},
        from:{id:owner,is_bot:false,first_name:'Test'},text,
        ...(text.startsWith('/') ? {entities:[{type:'bot_command',offset:0,length:text.split(' ')[0].length}]} : {}),
      },
    };
    return bot.handleUpdate(update);
  }
  function callback(owner: number, data: string, chat = owner) {
    return bot.handleUpdate({update_id:++sequence,callback_query:{id:String(sequence),from:{id:owner,is_bot:false,first_name:'Test'},
      chat_instance:String(chat),data,message:{message_id:++sequence,date:1,
        chat:chat === owner ? {id:chat,type:'private',first_name:'Test'} : {id:chat,type:'supergroup',title:'Test'},from:identity,text:'Test'},
    }});
  }
  return {db,work,out,record,message,callback,groups:stop.drainGroups,drain:stop.drainRequests,
    close:async () => {await stop(); db.close();}};
}

it.each([5,10,20,50])('handles %i virtual users in FIFO with isolated durable conversations',async count => {
  const order: number[] = [];
  const captured = new Map<number,Request>();
  let active = 0, peak = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const upstream = new MockProvider();
  const stream = upstream.stream.bind(upstream);
  vi.spyOn(upstream,'stream').mockImplementation(async function* (request) {
    active++;
    peak = Math.max(peak,active);
    order.push(request.owner);
    captured.set(request.owner,request);
    try { await gate; yield* stream(request); }
    finally { active--; }
  });
  const h = harness(5,upstream);
  try {
    for (let id=1; id<=count; id++) {
      h.record(id);
      await h.message(id,'/new');
      await h.message(id,'/memory ' + note(id));
      const dialog = Number(h.db.prepare('SELECT active_dialog FROM users WHERE id=?').get(id)?.active_dialog);
      h.db.prepare("INSERT INTO messages(dialog,role,content) VALUES (?,'user',?)").run(dialog,'[prior-' + id + ']');
      await h.message(id,question(id));
    }
    expect(h.work.running).toBe(5);
    expect(h.work.pending).toBe(count-5);
    if (count > 5) expect(h.out.some(item => item.chat === count && item.text === 'Позиция в очереди: ' + (count-5))).toBe(true);
    release();
    await h.drain();
    expect(order).toEqual(Array.from({length:count},(_,i) => i+1));
    expect(peak).toBe(5);
    expect(h.work.size).toBe(0);
    expect(h.db.prepare('SELECT count(*) AS n FROM ai_requests WHERE payload IS NOT NULL').get()?.n).toBe(0);
    expect(h.db.prepare("SELECT count(*) AS n FROM jobs WHERE status='ok'").get()?.n).toBe(count);
    for (const [id,request] of captured) {
      expect(request.messages.map(item => item.content)).toEqual(['[prior-' + id + ']',question(id)]);
      expect(request.instructions.match(/\[private-memory-\d+\]/g)).toEqual([note(id)]);
      expect(request.instructions).toContain('Student ' + id);
      expect(h.out.filter(item => item.chat === id).some(item => item.text.includes(question(id)))).toBe(true);
    }
    expect(h.out.filter(item => item.text.includes('Тестовый ответ')).length).toBe(count);
  } finally { release(); await h.close(); }
});

it('cancels the waiting request only for its owner and ignores replayed Telegram updates',async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const upstream = new MockProvider();
  const stream = upstream.stream.bind(upstream);
  const calls = vi.spyOn(upstream,'stream').mockImplementation(async function* (request) {
    await gate;
    yield* stream(request);
  });
  const h = harness(1,upstream);
  try {
    for (const id of [1,2,3]) h.record(id);
    await h.message(1,'first',1,25);
    await h.message(2,'second',2,25);
    const token = h.out.at(-1)?.data?.match(/aiq:[a-f0-9]{20}/)?.[0];
    expect(token).toBeDefined();
    await h.callback(3,token!);
    expect(h.work.position(2)).toBe(1);
    await h.message(3,'/rules',-35);
    await h.groups();
    expect(h.out.some(item => item.chat === -35 && item.text !== 'Запрос недоступен.')).toBe(true);
    expect(h.work.running).toBe(1);

    await h.callback(2,token!, -35);
    await h.groups();
    expect(h.work.position(2)).toBe(1);
    await h.callback(2,token!);
    expect(h.work.position(2)).toBeUndefined();
    await h.message(3,'third',3,25);
    expect(h.work.position(3)).toBe(1);
    release();
    await h.drain();
    await h.message(1,'first',1,25);
    await h.message(2,'second',2,25);
    expect(calls.mock.calls.map(([r]) => r.owner)).toEqual([1,3]);
    expect(h.db.prepare("SELECT status FROM jobs WHERE owner=2").get()?.status).toBe('cancelled');
  } finally { release(); await h.close(); }
});

it('keeps waiting work after restart, drops uncertain active work and honors provider backoff',async () => {
  const dir = await mkdtemp(join(tmpdir(),'bastion-queue-'));
  const path = join(dir,'bot.sqlite');
  const order:number[] = [];
  const task = {kind:'private' as const,text:'queued',format:'text'};
  const db = openStore(path);
  const originalWork = new WorkQueue(1);
  const original = new InferenceQueue(db,originalWork);
  originalWork.pauseUntil(Date.now()+10000);
  for (const owner of [11,12,13,14]) original.enqueue(owner,owner,'m:' + owner + ':1',task,'general');
  originalWork.stop();
  await original.drain();
  db.prepare("UPDATE jobs SET status='running' WHERE owner=11").run();
  db.close();
  const reopened = openStore(path);
  const work = new WorkQueue(2);
  const queue = new InferenceQueue(reopened,work);
  let observedBackoff = false;
  queue.bind(async ({owner,job}) => {
    order.push(owner);
    if (owner === 12) throw new ProviderError('provider_http_429',429,1000);
    queue.finish(job,'ok');
  },async () => {
    observedBackoff = queue.status().startsWith('пауза');
    expect(() => queue.assertProviderReady()).toThrow('provider_http_429');
  });
  try {
    queue.recover();
    queue.recover();
    await delay(25);
    expect(order).toEqual([12,13]);
    expect(originalWork.size).toBe(0);
    await queue.drain();
    expect(observedBackoff).toBe(true);
    expect(order).toEqual([12,13,14]);
    expect(reopened.prepare("SELECT status FROM jobs WHERE owner=11").get()?.status).toBe('interrupted');
    expect(queue.metrics()).toMatchObject({successful:2,failed:2});
    expect(reopened.prepare('SELECT count(*) AS n FROM ai_requests WHERE payload IS NOT NULL').get()?.n).toBe(0);
  } finally { work.stop(); await queue.drain(); reopened.close(); await rm(dir,{recursive:true,force:true}); }
});

it('shows the queue to delegated admins while only OWNER can change the persisted limit',async () => {
  const h = harness();
  try {
    h.record(1);
    h.record(2);
    h.db.prepare("UPDATE users SET role='admin' WHERE id=2").run();
    h.db.prepare("INSERT INTO admin_permissions VALUES (2,'queue')").run();
    await h.callback(2,'adm:queue');
    expect(h.out.at(-1)?.text).toContain('Активные задачи: 0/5');
    expect(h.out.at(-1)?.data).not.toContain('adm:queuelimit');
    await h.callback(2,'adm:queuelimit');
    await h.message(2,'3');
    expect(h.work.limit).toBe(5);
    await h.drain();
    await h.callback(1,'adm:queuelimit');
    await h.message(1,'6');
    expect(h.work.limit).toBe(5);
    await h.message(1,'2');
    expect(h.work.limit).toBe(2);
    expect(h.db.prepare("SELECT value FROM settings WHERE key='ai_concurrency'").get()?.value).toBe('2');
  } finally { await h.close(); }
});

it('deletes conversation memory without affecting a different dialog or the profile',async () => {
  const h = harness();
  try {
    h.record(1);
    await h.message(1,'/new');
    await h.message(1,'/memory first memory');
    await h.message(1,'first question');
    await h.drain();
    const first = h.db.prepare('SELECT active_dialog FROM users WHERE id=1').get()?.active_dialog;
    await h.message(1,'/new');
    await h.message(1,'/memory second memory');
    const second = h.db.prepare('SELECT active_dialog FROM users WHERE id=1').get()?.active_dialog;
    await h.message(1,'/forget');
    expect(h.db.prepare('SELECT note FROM dialog_memory WHERE dialog=?').get(second!)?.note).toBeUndefined();
    expect(h.db.prepare('SELECT note FROM dialog_memory WHERE dialog=?').get(first!)?.note).toBe('first memory');
    await h.callback(1,'use:' + first);
    await h.message(1,'/memory');
    expect(h.out.at(-1)?.text).toBe('first memory');
    await h.callback(1,'delq:' + first);
    const confirm = h.out.at(-1)?.data?.match(/del:\d+:[a-f0-9]{20}/)?.[0];
    expect(confirm).toBeDefined();
    await h.callback(1,confirm!);
    expect(h.db.prepare('SELECT count(*) AS n FROM messages WHERE dialog=?').get(first!)?.n).toBe(0);
    expect(h.db.prepare('SELECT note FROM dialog_memory WHERE dialog=?').get(first!)?.note).toBeUndefined();
    await h.message(1,'/clearhistory');
    const purge = h.out.at(-1)?.data?.match(/purge:[a-f0-9]{20}/)?.[0];
    expect(purge).toBeDefined();
    await h.callback(1,purge!);
    expect(h.db.prepare('SELECT count(*) AS n FROM dialogs WHERE owner=1').get()?.n).toBe(0);
    await h.message(1,'/new');
    expect(Number(h.db.prepare('SELECT active_dialog FROM users WHERE id=1').get()?.active_dialog)).toBeGreaterThan(Number(second));
    expect(h.db.prepare('SELECT grade FROM users WHERE id=?').get(1)?.grade).toBe(7);
  } finally { await h.close(); }
});

it('restores a private profile, memory and context from disk without joining its other dialogs',async () => {
  const dir = await mkdtemp(join(tmpdir(),'bastion-dialogs-'));
  const path = join(dir,'bot.sqlite');
  const first = harness(5,new MockProvider(),path);
  let initial: number;
  try {
    first.record(1);
    await first.message(1,'/new');
    initial = Number(first.db.prepare('SELECT active_dialog FROM users WHERE id=1').get()?.active_dialog);
    await first.message(1,'/memory First dialog memory');
    await first.message(1,'Previous private question');
    await first.drain();
    await first.message(1,'/new');
    await first.message(1,'/memory Other dialog memory');
  } finally { await first.close(); }
  const upstream = new MockProvider();
  const stream = vi.spyOn(upstream,'stream');
  const reopened = harness(5,upstream,path);
  try {
    await reopened.callback(1,'use:' + initial);
    await reopened.message(1,'Follow-up after restart');
    await reopened.drain();
    const [request] = stream.mock.calls[0];
    expect(request.instructions).toContain('First dialog memory');
    expect(request.instructions).not.toContain('Other dialog memory');
    expect(request.instructions).toContain('Student 1');
    expect(request.messages.at(0)?.content).toBe('Previous private question');
    expect(request.messages.at(-1)?.content).toBe('Follow-up after restart');
  } finally { await reopened.close(); await rm(dir,{recursive:true,force:true}); }
});

it('releases a timed-out slot and starts waiting jobs only as the revised limit permits',async () => {
  const queue = new WorkQueue(2);
  const started: number[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const slow = queue.run(1,async signal => {
    started.push(1);
    await delay(500,undefined,{signal});
  },25);
  const timedOut = expect(slow).rejects.toMatchObject({name:'AbortError'});
  const other = queue.run(2,async () => { started.push(2); await gate; });
  queue.setLimit(1);
  const waiting = queue.run(3,async () => { started.push(3); });
  await timedOut;
  expect(started).toEqual([1,2]);
  expect(queue.position(3)).toBe(1);
  release();
  await Promise.all([other,waiting]);
  await queue.drain();
  expect(started).toEqual([1,2,3]);
  expect(queue.size).toBe(0);
});

it('releases work and payload references after repeated batches of 50 mock users',async () => {
  const db = openStore(':memory:');
  const work = new WorkQueue(5,Infinity);
  const queue = new InferenceQueue(db,work);
  const provider = new MockProvider();
  queue.bind(async ({job,owner,task},signal) => {
    for await (const response of provider.stream({
      owner,model:'mock',instructions:'',messages:[{role:'user',content:task.text}],signal,
    })) expect(response).toContain(question(owner));
    queue.finish(job,'ok');
  },async () => {});
  const collectHeap = () => { global.gc?.(); return process.memoryUsage().heapUsed; };
  try {
    let baseline = 0;
    for (let wave = 0; wave < 10; wave++) {
      for (let id = 1; id <= 50; id++) {
        expect(queue.enqueue(id,id,'test:'+wave+':'+id,{kind:'private',format:'text',text:question(id)},'test').state).toBe('accepted');
      }
      await queue.drain();
      expect(work.size).toBe(0);
      expect(db.prepare('SELECT count(*) AS n FROM ai_requests WHERE payload IS NOT NULL').get()?.n).toBe(0);
      if (wave === 1) baseline = collectHeap();
    }
    const retained = collectHeap() - baseline;
    if (global.gc) {
      console.info('Queue heap delta after 400 additional mock requests with GC: ' + retained + ' bytes');
      expect(retained).toBeLessThan(8 * 1024 * 1024);
    }
    expect(queue.metrics()?.successful).toBe(500);
  } finally { work.stop(); await queue.drain(); db.close(); }
});

it('releases the inference slot while an earlier response is still being delivered',async () => {
  const db = openStore(':memory:');
  const work = new WorkQueue(1);
  const queue = new InferenceQueue(db,work);
  let deliver!: () => void;
  const delivery = new Promise<void>(resolve => { deliver = resolve; });
  let second = false;
  queue.bind(async ({job,owner}) => {
    queue.finish(job,'ok');
    if (owner === 1) return () => delivery;
    second = true;
  },async () => {});
  try {
    for (const owner of [1,2]) queue.enqueue(owner,owner,'m:' + owner + ':1',{kind:'private',text:'Question',format:'pdf'},'general');
    await work.drain();
    expect(second).toBe(true);
    expect(work.size).toBe(0);
  } finally { deliver(); await queue.drain(); db.close(); }
});

it('queues distinct requests from the same user without letting them occupy two slots',async () => {
  const upstream = new MockProvider();
  const stream = upstream.stream.bind(upstream);
  const started: {owner:number; question:string}[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(upstream,'stream').mockImplementation(async function* (request) {
    const current = request.messages.at(-1)!.content;
    started.push({owner:request.owner,question:current});
    if (current === 'first 1') await gate;
    if (current === 'second 1') expect(request.messages.at(0)?.content).toBe('first 1');
    yield* stream(request);
  });
  const h = harness(2,upstream);
  try {
    h.record(1);
    h.record(2);
    await h.message(1,'first 1');
    await h.message(1,'second 1');
    await h.message(1,'third 1');
    const cancelThird = h.out.at(-1)?.data?.match(/aiq:[a-f0-9]{20}/)?.[0];
    expect(cancelThird).toBeDefined();
    await h.message(2,'first 2');
    await vi.waitFor(() => expect(started).toEqual([{owner:1,question:'first 1'},{owner:2,question:'first 2'}]));
    await h.callback(1,cancelThird!);
    release();
    await h.drain();
    expect(started.at(-1)).toEqual({owner:1,question:'second 1'});
    expect(started).toHaveLength(3);
  } finally { release(); await h.close(); }
});

it('shows accurate disabled authentication state and rejects forged login callbacks',async () => {
  const h = harness(5,new DisabledProvider());
  try {
    h.record(1);
    await h.callback(1,'adm:connections');
    expect(h.out.at(-1)?.text).toContain('ChatGPT отключён в этой установке');
    expect(h.out.at(-1)?.data).not.toContain('adm:probe');
    expect(h.out.at(-1)?.text).not.toContain('Оплачиваемый API');
    const start = h.out.length;
    await h.callback(1,'adm:plansignin');
    expect(h.out).toHaveLength(start);
  } finally { await h.close(); }
});

it('offers a local launch link only to OWNER and keeps one authorization session',async () => {
  const upstream = new ChatGPTPlanProvider({access:async () => { throw new Error('test network call'); }},1);
  const h = harness(5,upstream,':memory:',true);
  try {
    h.record(1);
    h.record(2);
    h.db.prepare("UPDATE users SET role='admin' WHERE id=2").run();
    await h.callback(2,'adm:plansignin');
    await h.callback(1,'adm:plansignin',-10);
    await h.groups();
    expect(h.out).toHaveLength(0);
    await h.callback(1,'adm:connections');
    expect(h.out.at(-1)?.data).toContain('adm:plansignin');
    await h.callback(1,'adm:plansignin');
    await vi.waitFor(() => expect(h.out.at(-1)?.text).toMatch(/http:\/\/127\.0\.0\.1:\d+\/auth\/start\/[A-Za-z0-9_-]{43}/));
    expect(h.out.at(-1)?.text).not.toContain('auth.openai.com');
    await h.callback(1,'adm:plansignin');
    expect(h.out.at(-1)?.text).toContain('Вход уже начат');
  } finally { await h.close(); }
});
