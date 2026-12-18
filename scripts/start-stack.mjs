import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { publicEnv } from '../web/src/config.ts';

const directory = fileURLToPath(new URL('../',import.meta.url));
const allowed = new Set([...publicEnv,'PATH','SYSTEMROOT','WINDIR','TEMP','TMP','NODE_ENV']);
const webEnv = Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => allowed.has(key) || allowed.has(key.toUpperCase())));
const web = spawn(process.execPath,['web/src/index.ts'],{cwd:directory,env:webEnv,stdio:'inherit'});
const bot = spawn(process.execPath,['--disable-warning=ExperimentalWarning','dist/index.js'],{
  cwd:directory,env:process.env,stdio:'inherit',
});
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  web.kill('SIGTERM');
  bot.kill('SIGTERM');
  const timeout = setTimeout(()=> { web.kill('SIGKILL'); bot.kill('SIGKILL'); },12000);
  timeout.unref();
}
web.on('error',()=>stop(1));
web.on('exit',code=>stop(code ?? 1));
bot.on('error',()=>console.error('BASTION stack: bot could not start; website stays available'));
bot.on('exit',()=> {
  if (!stopping) console.error('BASTION stack: bot stopped; website stays available');
});
process.once('SIGINT',()=>stop(0));
process.once('SIGTERM',()=>stop(0));
