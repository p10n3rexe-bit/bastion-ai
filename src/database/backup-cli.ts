import { existsSync } from 'node:fs';
import { configuration } from '../config/env.js';
import { openStore } from './store.js';
import { snapshot } from './backup.js';

const config = configuration();
process.umask(0o077);
const target = process.argv[2] ?? './data/backups/bastion-' + Date.now() + '.sqlite';
if (!existsSync(config.DATABASE_PATH) || existsSync(target)) throw new Error('Database missing or backup already exists');
const db = openStore(config.DATABASE_PATH);
try { await snapshot(db, target); console.log(target); }
finally { db.close(); }
