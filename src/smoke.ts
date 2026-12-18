import { strict as assert } from 'node:assert';
import { openStore } from './database/store.js';
import { Renderer } from './services/rendering/render.js';
import { MockProvider } from './providers/providers.js';
import { modelAllowlist, RestrictedProvider } from './security/model-allowlist.js';

const db = openStore(':memory:');
const browser = new Renderer(process.env.CHROMIUM_PATH);
try {
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok');
  const provider = new RestrictedProvider(new MockProvider(),modelAllowlist('[]','mock'));
  const signal = AbortSignal.timeout(60000);
  for await (const text of provider.stream({
    owner:1, model:'mock', instructions:'', messages:[{ role:'user', content:'2 + 2' }], signal,
  })) assert.match(text,/MockProvider/);
  let peak = 0;
  let peakBrowser = 0;
  const { readFileSync, readdirSync } = await import('node:fs');
  if (process.env.BASTION_EXPECT_MEMORY) {
    let cap: string;
    try { cap = readFileSync('/sys/fs/cgroup/memory.max','utf8').trim(); }
    catch { cap = readFileSync('/sys/fs/cgroup/memory/memory.limit_in_bytes','utf8').trim(); }
    assert.equal(cap,process.env.BASTION_EXPECT_MEMORY,'Docker memory limit');
  }
  const sample = setInterval(() => {
    peak = Math.max(peak,process.memoryUsage.rss());
    let browserRss = 0;
    if (process.platform !== 'linux') return;
    for (const dir of readdirSync('/proc').filter(value => /^\d+$/.test(value))) {
      try {
        const status = readFileSync('/proc/' + dir + '/status','utf8');
        if (/^Name:\s+chromium/m.test(status)) browserRss += Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0) * 1024;
      } catch {}
    }
    peakBrowser = Math.max(peakBrowser,browserRss);
  }, 50);
  try {
    const source = '# BASTION AI\n\nПроверка формулы $x^2 + 2x + 1$\n\n## Решение\n\n| a | b |\n| - | - |\n| 2 | 4 |\n\n' +
      'Проверяем перенос длинного решения.\n\n'.repeat(65);
    const png = await browser.make('photo',source,signal);
    assert.ok(png.length >= 2);
    assert.equal(png[0].buffer.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.equal((await browser.make('pdf',source,signal))[0].buffer.subarray(0,5).toString(),'%PDF-');
    assert.equal((await browser.make('presentation',source,signal))[0].buffer.subarray(0,2).toString(),'PK');
    console.log(JSON.stringify({ result:'ok', pages:png.length, nodePeakRss:peak, chromiumProcessesPeakRssSum:peakBrowser }));
  } finally { clearInterval(sample); }
} finally { await browser.close(); db.close(); }
