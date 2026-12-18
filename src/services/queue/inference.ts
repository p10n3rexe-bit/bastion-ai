import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ProviderError } from '../../providers/providers.js';
import type { WorkQueue } from './queue.js';

export type PrivateTask = {
  kind: 'private'; text: string; dialog?: number; account?: string; source?: number;
  action?: string; format: string;
  file?: { id: string; name: string; mime?: string; size?: number };
};
export type GroupTask = {
  kind: 'group'; text: string; message: number; thread?: number; effort?: 'medium' | 'high' | 'xhigh';
};
type Task = PrivateTask | GroupTask;
export type Queued<T extends Task = Task> = { job: number; owner: number; chat: number; token: string; task: T };
type Stored = { job: number; owner: number; chat: number; token: string; payload: string };
type Delivery = () => Promise<unknown>;
type Run = (entry: Queued, signal: AbortSignal) => Promise<Delivery | void>;

export class InferenceQueue {
  private runner?: Run;
  private readonly pending = new Set<Promise<unknown>>();
  private retryAt = 0;
  private providerResult = '';
  private recovered = false;
  constructor(private readonly db: DatabaseSync, readonly work: WorkQueue) {}

  bind(run: Run, privateNotice: (entry: Queued, error: unknown) => Promise<unknown>) {
    this.runner = run;
    this.notice = privateNotice;
  }
  private notice?: (entry: Queued, error: unknown) => Promise<unknown>;

  recover() {
    if (this.recovered) return;
    this.recovered = true;
    this.db.exec(`BEGIN IMMEDIATE;
      UPDATE jobs SET status='interrupted' WHERE status='running'
        OR (status='queued' AND NOT EXISTS (SELECT 1 FROM ai_requests r WHERE r.job=jobs.id AND r.payload IS NOT NULL));
      UPDATE ai_requests SET payload=NULL WHERE payload IS NOT NULL AND job IN
        (SELECT id FROM jobs WHERE status NOT IN ('queued','running'));
      COMMIT;`);
    const value = Number(this.db.prepare("SELECT value FROM settings WHERE key='ai_retry_at'").get()?.value);
    if (Number.isSafeInteger(value) && value > Date.now()) {
      this.retryAt = value;
      this.work.pauseUntil(value);
    }
    const rows = this.db.prepare(`SELECT r.job,r.owner FROM ai_requests r JOIN jobs j ON j.id=r.job
      WHERE j.status='queued' AND r.payload IS NOT NULL ORDER BY r.job`).all();
    for (const row of rows) this.dispatch(Number(row.job), Number(row.owner));
  }

  seen(event: string) { return Boolean(this.db.prepare('SELECT 1 FROM ai_requests WHERE event=?').get(event)); }

  enqueue(owner: number, chat: number, event: string, task: Task, subject: string) {
    if (this.seen(event)) return { state: 'duplicate' as const };
    if (this.work.stopped || this.work.size >= this.work.capacity) return { state: 'busy' as const };
    const token = randomBytes(10).toString('hex');
    let job: number;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      job = Number(this.db.prepare("INSERT INTO jobs(owner,status,format,subject,started) VALUES (?,'queued',?,?,?)")
        .run(owner, task.kind === 'private' ? task.format : 'text', subject, Date.now()).lastInsertRowid);
      this.db.prepare('INSERT INTO ai_requests(job,owner,chat,event,token,payload) VALUES (?,?,?,?,?,?)')
        .run(job, owner, chat, event, token, JSON.stringify(task));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.dispatch(job, owner);
    return { state: 'accepted' as const, token };
  }

  list(owner: number, chat: number, token?: string) {
    const rows = this.db.prepare(`SELECT job,token FROM ai_requests
      WHERE owner=? AND chat=? AND payload IS NOT NULL AND (? IS NULL OR token=?)
      ORDER BY job LIMIT 8`).all(owner,chat,token ?? null,token ?? null);
    return rows.flatMap(row => {
      const job = Number(row.job);
      const position = this.work.position(job);
      return position === undefined ? [] : [{ job, token:String(row.token), position }];
    });
  }
  current(owner: number, chat: number, token?: string) {
    return this.list(owner,chat,token)[0];
  }
  cancel(owner: number, chat: number, token?: string) {
    const entry = this.current(owner,chat,token);
    return Boolean(entry && this.cancelJob(entry.job));
  }
  cancelJob(job: number) {
    if (this.work.position(job)) this.finish(job,'cancelled');
    return this.work.cancel(job);
  }
  cancelOwner(owner: number, chat?: number, dialog?: number) {
    const rows = this.db.prepare(`SELECT job FROM ai_requests WHERE owner=? AND payload IS NOT NULL
      AND (? IS NULL OR chat=?) AND (? IS NULL OR json_extract(payload,'$.dialog')=?)`)
      .all(owner,chat ?? null,chat ?? null,dialog ?? null,dialog ?? null);
    for (const row of rows) this.cancelJob(Number(row.job));
  }
  assertProviderReady() {
    if (this.retryAt > Date.now()) throw new ProviderError('provider_http_429');
  }

  finish(job: number, status: 'ok' | 'ok_medium' | 'failed' | 'cancelled' | 'interrupted') {
    this.db.exec('SAVEPOINT finish_ai');
    try {
      this.db.prepare(`UPDATE jobs SET status=?,elapsed=?-(SELECT execution_started FROM ai_requests WHERE job=?)
        WHERE id=? AND status IN ('queued','running')`).run(status,Date.now(),job,job);
      this.db.prepare('UPDATE ai_requests SET payload=NULL WHERE job=?').run(job);
      this.db.exec('RELEASE finish_ai');
    } catch (error) {
      this.db.exec('ROLLBACK TO finish_ai; RELEASE finish_ai');
      throw error;
    }
  }

  noteProviderError(error: unknown) {
    if (!(error instanceof ProviderError)) return;
    if (error.status === 429) {
      this.retryAt = Math.max(this.retryAt,Math.min(8640000000000000,Date.now() + Math.max(1000,error.retryMs)));
      this.work.pauseUntil(this.retryAt);
      this.db.prepare("INSERT OR REPLACE INTO settings VALUES ('ai_retry_at',?)").run(String(this.retryAt));
    }
    this.providerResult = 'последний вызов недоступен';
  }

  private dispatch(job: number, owner: number) {
    if (this.work.has(job)) return;
    let entry: Queued | undefined;
    const completion = this.work.run(job, async signal => {
      const row = this.db.prepare('SELECT job,owner,chat,token,payload FROM ai_requests WHERE job=? AND payload IS NOT NULL')
        .get(job) as Stored | undefined;
      if (!row) return;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.prepare("UPDATE jobs SET status='running' WHERE id=? AND status='queued'").run(job);
        this.db.prepare('UPDATE ai_requests SET execution_started=? WHERE job=?').run(Date.now(),job);
        this.db.exec('COMMIT');
      } catch (error) { this.db.exec('ROLLBACK'); throw error; }
      try {
        const {payload,...scope} = row;
        entry = {...scope,task:JSON.parse(payload) as Task};
        if (!this.runner) throw new Error('inference_not_configured');
        const deliver = await this.runner(entry,signal);
        this.providerResult = 'последний запрос успешен';
        return deliver;
      } catch (error) {
        this.noteProviderError(error);
        signal.throwIfAborted();
        throw error;
      }
    },120000,owner).then(async deliver => {
      if (deliver) await deliver();
    }, async error => {
      if (this.work.stopped && !entry) return; // A queued request remains on disk for recovery.
      const cancelled = error instanceof Error && error.name === 'AbortError';
      this.finish(job, this.work.stopped ? 'interrupted' : cancelled ? 'cancelled' : 'failed');
      if (entry && !cancelled && !this.work.stopped) await this.notice?.(entry,error);
    }).catch(() => {}).finally(() => this.pending.delete(completion));
    this.pending.add(completion);
  }

  async drain() {
    await this.work.drain();
    while (this.pending.size) await Promise.allSettled(this.pending);
  }
  status() {
    if (this.retryAt > Date.now()) return 'пауза до ' + new Date(this.retryAt).toISOString();
    return this.providerResult;
  }
  metrics() {
    return this.db.prepare(`SELECT
      count(CASE WHEN j.status IN ('ok','ok_medium') THEN 1 END) AS successful,
      count(CASE WHEN j.status IN ('failed','interrupted') THEN 1 END) AS failed,
      avg(CASE WHEN j.status IN ('ok','ok_medium') THEN j.elapsed END) AS response,
      avg(r.execution_started-j.started) AS waiting
      FROM ai_requests r JOIN jobs j ON j.id=r.job WHERE j.started>=?`).get(Date.now()-86400000);
  }
}
