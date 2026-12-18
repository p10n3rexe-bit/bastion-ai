import { spawnSync } from 'node:child_process';
const image = process.argv.slice(2).find(arg => !arg.startsWith('-')) ?? 'bastion-ai:matrix';
const inherited = {stdio:'inherit'};
const browser = process.argv.includes('--browser');
const limits = [['512m',512],['1g',1024],['2g',2048],['4g',4096]];
const run = args => spawnSync('docker',args,inherited);
const result = process.argv.includes('--no-build') ? {status:0} : run(['build','-t',image,'.']);
if (result.status !== 0) {
  console.error('Matrix could not build the image: ' + (result.error?.message ?? result.status));
  process.exitCode = 1;
} else {
  let failed = false;
  for (const [limit,mib] of limits) {
    console.log('\nBASTION Docker RAM: ' + limit);
    const test = run(['run','--rm','--memory',limit,'--memory-swap',limit,'--cpus','1.25',
      '--env','BASTION_EXPECT_MEMORY=' + mib * 1024 ** 2,
      ...(browser ? ['--user','bastion-browser'] : []),image,'node',browser ? 'scripts/browser-smoke.mjs' : 'dist/smoke.js']);
    if (test.status !== 0) failed = true;
    console.log('Result ' + limit + ': ' + (test.status === 0 ? 'PASS' : 'FAIL ' + (test.error?.message ?? test.status)));
  }
  process.exitCode = Number(failed);
}
