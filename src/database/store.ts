import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openStore(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, owner INTEGER NOT NULL, client TEXT UNIQUE NOT NULL,
      subject TEXT NOT NULL, encrypted TEXT, state TEXT NOT NULL,
      expires INTEGER NOT NULL, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS selected_accounts (
      owner INTEGER PRIMARY KEY, account TEXT REFERENCES accounts(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, name TEXT DEFAULT '', grade INTEGER DEFAULT 0,
      country TEXT DEFAULT '', curriculum TEXT DEFAULT '', language TEXT DEFAULT 'ru',
      format TEXT DEFAULT 'auto', detail TEXT DEFAULT 'standard', model TEXT DEFAULT '',
      mode TEXT DEFAULT 'instant', role TEXT DEFAULT 'student', blocked INTEGER DEFAULT 0,
      stage INTEGER DEFAULT 0, active_dialog INTEGER, updated INTEGER NOT NULL,
      created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_permissions (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      permission TEXT NOT NULL,
      PRIMARY KEY (user_id, permission)
    );
    CREATE TABLE IF NOT EXISTS dialogs (
      id INTEGER PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL, master TEXT NOT NULL, version TEXT NOT NULL, model TEXT NOT NULL,
      account TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY, dialog INTEGER NOT NULL REFERENCES dialogs(id) ON DELETE CASCADE,
      role TEXT NOT NULL, content TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY, owner INTEGER, status TEXT NOT NULL,
      format TEXT, subject TEXT, started INTEGER NOT NULL, elapsed INTEGER
    );
    CREATE TABLE IF NOT EXISTS dialog_memory (
      dialog INTEGER PRIMARY KEY REFERENCES dialogs(id) ON DELETE CASCADE,
      note TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dialogs_owner_updated ON dialogs(owner,updated);
    CREATE INDEX IF NOT EXISTS messages_dialog_id ON messages(dialog,id);
    CREATE INDEX IF NOT EXISTS jobs_owner_started ON jobs(owner,started);
    CREATE TABLE IF NOT EXISTS ai_requests (
      job INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      owner INTEGER NOT NULL,
      chat INTEGER NOT NULL,
      event TEXT NOT NULL UNIQUE,
      token TEXT NOT NULL UNIQUE,
      payload TEXT,
      execution_started INTEGER
    );
    CREATE INDEX IF NOT EXISTS ai_requests_pending_chat ON ai_requests(owner,chat,job) WHERE payload IS NOT NULL;
    CREATE TABLE IF NOT EXISTS prompt_versions (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, body TEXT NOT NULL,
      enabled INTEGER NOT NULL, author INTEGER NOT NULL, created INTEGER NOT NULL
    );
  `);
  return db;
}

// An OS-level SQLite lock is released automatically if the process exits.
export function lockPlanRuntime(path: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(path + '.runtime-lock');
  try { lock.exec('PRAGMA busy_timeout=1000; BEGIN EXCLUSIVE'); }
  catch {
    lock.close();
    throw new Error('Stop the other bot or Plan Usage process before opening this database');
  }
  return lock;
}
