import { readFile, readdir, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Logger } from 'pino';
import type { DatabaseSync } from 'node:sqlite';
import { snapshot } from '../database/backup.js';

const day = 86400000;
const automaticName = /^auto-\d{13}\.sqlite$/;
const metric = async (name: string) => (await readFile('/sys/fs/cgroup/' + name, 'utf8').catch(() => '')).trim();
const numeric = (value: string) => /^\d+$/.test(value) ? Number(value) : undefined;

export function operations(options: {
  db: DatabaseSync; databasePath: string; logger: Logger; backupHours: number; retention: number;
  metricSeconds: number; status: () => { queued: number; rendering: number };
}) {
  const { db, databasePath, logger, backupHours, retention, metricSeconds, status } = options;
  const data = dirname(databasePath);
  const backups = join(data,'backups');
  let taking: Promise<void> | undefined;
  let previous = { cpu: process.cpuUsage(), time: process.hrtime.bigint(), group: undefined as number | undefined };
  let closed = false;
  async function metrics() {
    const [disk, used, limit, cpuStat, cpuMax] = await Promise.all([
      statfs(data), metric('memory.current'), metric('memory.max'), metric('cpu.stat'), metric('cpu.max'),
    ]);
    if (closed) return;
    const now = process.hrtime.bigint();
    const elapsed = Number(now - previous.time) / 1000;
    const cpu = process.cpuUsage(previous.cpu);
    const group = numeric(/(?:^|\n)usage_usec (\d+)/.exec(cpuStat)?.[1] ?? '');
    const [quota, period] = cpuMax.split(/\s+/).map(numeric);
    const containerCpu = group !== undefined && previous.group !== undefined
      ? Math.round((group - previous.group) / elapsed * 100) : undefined;
    previous = { time: now, cpu: process.cpuUsage(), group };
    const storage = disk.bavail * disk.bsize;
    const memory = numeric(used);
    const memoryLimit = numeric(limit);
    const payload = {
      ...status(), cpuPercentNode: Math.round((cpu.user + cpu.system) / elapsed * 100),
      cpuPercentContainer: containerCpu, cpuQuotaCores: quota && period ? quota / period : undefined,
      nodeRssBytes: process.memoryUsage.rss(), memoryBytes: memory, memoryLimitBytes: memoryLimit,
      diskFreeBytes: storage, diskTotalBytes: disk.blocks * disk.bsize,
    };
    if (storage < 256 * 1024 ** 2 || (memory && memoryLimit && memory > memoryLimit * 0.85)) {
      logger.warn(payload,'Bastion capacity threshold');
    } else logger.info(payload,'Bastion resources');
    if (process.env.BASTION_HEARTBEAT) {
      await writeFile(process.env.BASTION_HEARTBEAT,String(Date.now()),{ mode:0o600 });
    }
  }
  async function backupIfDue() {
    if (!backupHours || databasePath === ':memory:') return;
    const files = (await readdir(backups).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    })).filter(file => automaticName.test(file)).sort().reverse();
    const now = Date.now();
    const last = Number(files[0]?.slice(5,18) ?? 0);
    if (now - last < backupHours / 24 * day) return;
    const output = join(backups,'auto-' + now + '.sqlite');
    const pending = output + '.partial';
    try {
      await snapshot(db,pending);
      await rename(pending,output);
    } finally { await rm(pending,{ force:true }).catch(() => {}); }
    for (const file of files.slice(retention - 1)) await rm(join(backups,file),{ force:true });
    logger.info('Bastion automatic backup created');
  }
  function tick() {
    if (closed) return;
    void metrics().catch(() => logger.warn('Bastion resource sampling failed'));
    if (!taking) {
      taking = backupIfDue().catch(() => logger.error('Bastion automatic backup failed'))
        .finally(() => { taking = undefined; });
    }
  }
  const timer = setInterval(tick,metricSeconds * 1000);
  timer.unref();
  tick();
  return async () => {
    closed = true;
    clearInterval(timer);
    await taking;
  };
}
