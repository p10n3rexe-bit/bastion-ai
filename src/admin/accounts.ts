import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Vault } from '../security/vault.js';
import { credentialsSchema, OAuthError, refreshPlan, revokePlan, type Credentials } from '../providers/plan-oauth.js';

type AccountRow = {
  id: string; owner: number; client: string; subject: string;
  encrypted: string | null; state: string; expires: number; updated: number;
};

export class Accounts {
  private readonly pending = new Map<string, Promise<unknown>>();
  constructor(private readonly db: DatabaseSync, private readonly vault: Vault) {}

  hostId() {
    this.db.prepare("INSERT OR IGNORE INTO settings VALUES ('plan_host', ?)").run('urn:uuid:' + randomUUID());
    return (this.db.prepare("SELECT value FROM settings WHERE key='plan_host'").get() as { value: string }).value;
  }
  private row(owner: number, id: string) {
    return this.db.prepare('SELECT * FROM accounts WHERE owner=? AND id=?').get(owner, id) as AccountRow | undefined;
  }
  private secret(row: AccountRow) {
    if (!row.encrypted) throw new OAuthError('sign_in_required');
    return credentialsSchema.parse(this.vault.open(row.encrypted, JSON.stringify([row.owner, row.id, row.client])));
  }
  list(owner: number) {
    return this.db.prepare(`SELECT a.id, a.state, a.expires, a.updated,
      a.id IS s.account AS active FROM accounts a LEFT JOIN selected_accounts s ON s.owner=a.owner
      WHERE a.owner=? ORDER BY a.updated DESC`).all(owner);
  }
  active(owner: number) {
    return (this.db.prepare('SELECT account FROM selected_accounts WHERE owner=?').get(owner) as { account: string } | undefined)?.account;
  }
  select(owner: number, id: string) {
    if (this.row(owner, id)?.state !== 'ready') throw new OAuthError('sign_in_required');
    this.db.prepare('INSERT INTO selected_accounts VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET account=excluded.account')
      .run(owner, id);
  }
  identity(owner: number, id: string) {
    const row = this.row(owner, id);
    if (!row) throw new OAuthError('account_not_found');
    return { client: row.client, subject: row.subject, idToken: row.encrypted ? this.secret(row).idToken : undefined };
  }
  save(owner: number, credentials: Credentials) {
    const prior = this.db.prepare('SELECT * FROM accounts WHERE client=?').get(credentials.client) as AccountRow | undefined;
    if (prior && (prior.owner !== owner || prior.subject !== credentials.subject)) throw new OAuthError('identity_mismatch');
    const id = prior?.id ?? randomUUID();
    const encrypted = this.vault.seal(credentials, JSON.stringify([owner, id, credentials.client]));
    this.db.prepare(`INSERT INTO accounts VALUES (?,?,?,?,?,'ready',?,?)
      ON CONFLICT(id) DO UPDATE SET encrypted=excluded.encrypted,state='ready',expires=excluded.expires,updated=excluded.updated`)
      .run(id, owner, credentials.client, credentials.subject, encrypted, credentials.expires, Date.now());
    return id;
  }
  private async exclusive<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const prior = this.pending.get(id);
    const task = Promise.resolve(prior).catch(() => undefined).then(operation);
    this.pending.set(id, task);
    try { return await task; }
    finally { if (this.pending.get(id) === task) this.pending.delete(id); }
  }
  exportRegistration(owner: number, id: string) {
    const row = this.row(owner,id);
    if (!row || row.state !== 'ready') throw new OAuthError('sign_in_required');
    return this.vault.seal(this.secret(row),'bastion-plan-transfer:v1:' + owner);
  }
  async access(owner: number, id: string) {
    return this.exclusive(id, async () => {
      const row = this.row(owner, id);
      if (row?.state !== 'ready') throw new OAuthError('sign_in_required');
      const current = this.secret(row);
      if (current.expires > Date.now() + 90000) return current.accessToken;
      try {
        const updated = await refreshPlan(current);
        this.save(owner, updated);
        return updated.accessToken;
      } catch (error) {
        if (error instanceof OAuthError && ['invalid_grant', 'invalid_client', 'plan_permission_missing'].includes(error.code)) {
          this.db.prepare("UPDATE accounts SET state='reauthorize', updated=? WHERE owner=? AND id=?").run(Date.now(), owner, id);
        }
        throw error;
      }
    });
  }
  async disconnect(owner: number, id: string) {
    return this.exclusive(id, async () => {
      const row = this.row(owner, id);
      if (!row) throw new OAuthError('account_not_found');
      this.db.prepare('DELETE FROM selected_accounts WHERE owner=? AND account=?').run(owner, id);
      this.db.prepare("UPDATE accounts SET state='disconnected' WHERE owner=? AND id=?").run(owner, id);
      try { return row.encrypted ? await revokePlan(this.secret(row)).catch(() => false) : true; }
      finally {
        this.db.prepare('UPDATE accounts SET encrypted=NULL,expires=0,updated=? WHERE owner=? AND id=?').run(Date.now(), owner, id);
      }
    });
  }
}
