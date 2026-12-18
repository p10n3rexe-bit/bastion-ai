import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { publicEnv } from '../web/src/config.ts';
import { readGatewayOptions } from './browser-gateway.mjs';

const directory = fileURLToPath(new URL('../',import.meta.url));
const allowed = new Set([...publicEnv,'PATH','SYSTEMROOT','WINDIR','TEMP','TMP','NODE_ENV']);
const webEnv = Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => allowed.has(key) || allowed.has(key.toUpperCase())));
const browserKey = randomBytes(32).toString('base64url');
const gatewayEnv = Object.fromEntries(['PUBLIC_BASE_URL','BASTION_BROWSER_PROXY_IPS','OWNER_TELEGRAM_ID','PORT']
  .map(name => [name,process.env[name]]));
gatewayEnv.PATH = '/usr/bin:/bin';
gatewayEnv.BASTION_BROWSER_CONTROL_KEY = browserKey;
let browserEnabled = false;
if (process.env.BASTION_BROWSER_ENABLED === 'true') {
  try {
    if (process.getuid?.() !== 0) throw new Error('Dedicated browser user requires the Docker stack');
    readGatewayOptions(gatewayEnv);
    browserEnabled = true;
  } catch { console.warn('Bastion Browser disabled: check Docker stack, HTTPS origin and trusted ingress IPs'); }
}
function service(user,args,env) {
  return process.getuid?.() === 0
    ? spawn('setpriv',['--reuid='+user,'--regid='+user,'--init-groups','--',process.execPath,...args],{cwd:directory,env,stdio:'inherit'})
    : spawn(process.execPath,args,{cwd:directory,env,stdio:'inherit'});
}
const directWebEnv = {...webEnv};
const botEnv = {...process.env};
delete botEnv.BASTION_BROWSER_CONTROL_KEY;
if (browserEnabled) {
  webEnv.BASTION_WEB_INTERNAL = 'true';
  webEnv.PORT = '39090';
  webEnv.WEB_TRUST_PROXY_IPS = '127.0.0.1';
  botEnv.BASTION_BROWSER_CONTROL_KEY = browserKey;
}
let web = service('node',['web/src/index.ts'],webEnv);
const bot = service('node',['--disable-warning=ExperimentalWarning','dist/index.js'],botEnv);
const browser = browserEnabled ? service('bastion-browser',['scripts/start-browser-gateway.mjs'],gatewayEnv) : undefined;
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  web.kill('SIGTERM');
  bot.kill('SIGTERM');
  browser?.kill('SIGTERM');
  const timeout = setTimeout(()=> { web.kill('SIGKILL'); bot.kill('SIGKILL'); browser?.kill('SIGKILL'); },12000);
  timeout.unref();
}
function watchWeb(child) {
  child.on('error',()=>{ if (web === child) stop(1); });
  child.on('exit',code=>{ if (web === child) stop(code ?? 1); });
}
watchWeb(web);
let fallingBack = false;
function fallback() {
  if (stopping || fallingBack) return;
  fallingBack = true;
  // The dedicated UID also owns the display children if the gateway was killed unexpectedly.
  const reap = signal => {
    const child = spawn('pkill',['-'+signal,'-u','bastion-browser'],{stdio:'ignore'});
    child.on('error',()=>{});
  };
  reap('TERM');
  setTimeout(() => reap('KILL'),3000).unref();
  console.error('Bastion Browser gateway stopped; restarting the public website without remote access');
  const previous = web;
  const start = () => {
    if (stopping) return;
    web = service('node',['web/src/index.ts'],directWebEnv);
    watchWeb(web);
  };
  if (previous.exitCode !== null || previous.signalCode !== null) start();
  else {
    previous.prependOnceListener('exit',start);
    previous.kill('SIGTERM');
  }
}
browser?.on('error',fallback);
browser?.on('exit',fallback);
bot.on('error',()=>console.error('BASTION stack: bot could not start; website stays available'));
bot.on('exit',()=> {
  if (!stopping) console.error('BASTION stack: bot stopped; website stays available');
});
process.once('SIGINT',()=>stop(0));
process.once('SIGTERM',()=>stop(0));
