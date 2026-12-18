import { readFile } from 'node:fs/promises';

try {
  if (process.env.BASTION_RUN_MODE === 'stack') {
    const port = process.env.PORT?.trim() || '3000';
    if (!/^\d{1,5}$/.test(port)) throw new Error();
    const response = await fetch('http://127.0.0.1:' + port + '/healthz',{signal:AbortSignal.timeout(3000)});
    if (!response.ok || (await response.json()).service !== 'bastion-web') throw new Error();
  } else {
    const stamp = Number(await readFile(process.env.BASTION_HEARTBEAT || '/tmp/bastion-heartbeat','utf8'));
    const interval = Number(process.env.METRICS_INTERVAL_SECONDS || 60);
    if (!Number.isFinite(stamp) || stamp <= 0 || Date.now() - stamp > Math.max(90000,interval*2500)) throw new Error();
  }
} catch { process.exitCode = 1; }
