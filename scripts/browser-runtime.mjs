import { spawn, execFile } from 'node:child_process';
import { access, chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, statfs } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const exec = promisify(execFile);
const chatgpt = 'https://chatgpt.com/';
const display = ':96';
export const bridgePort = 6091;
const dimensions = '1024x768x24';

async function tcp(port) {
  return new Promise(resolve => {
    const socket = createConnection({host:'127.0.0.1',port});
    const finish = value => { socket.destroy(); resolve(value); };
    socket.setTimeout(300,() => finish(false));
    socket.once('error',() => finish(false));
    socket.once('connect',() => finish(true));
  });
}

async function privateDirectory(path) {
  await mkdir(path,{mode:0o700});
}

export function browserRuntime(base = '/app/data/.bastion-browser', programs = '/usr/bin:/bin') {
  const processes = new Map();
  let runtime;
  let transition;
  let stopping = false;
  const profile = join(base,'profile');

  function run(name,args,env) {
    const proc = spawn(name,args,{env,stdio:'ignore',detached:true});
    processes.set(name,proc);
    const ended = () => {
      if (processes.get(name) === proc && !stopping) {
        const previous = transition;
        const clean = () => serial(() => processes.get(name) === proc ? cleanup() : undefined).catch(() => {});
        if (previous) void previous.then(clean,clean);
        else queueMicrotask(clean);
      }
    };
    proc.once('error',ended);
    proc.once('exit',ended);
    return proc;
  }
  async function ready(check) {
    for (let i=0; i<40; i++) {
      if ([...processes.values()].some(child => child.exitCode !== null || !child.pid)) throw new Error('browser_process_exited');
      if (await check()) return;
      await delay(150);
    }
    throw new Error('browser_dependency_timeout');
  }
  async function cleanup() {
    stopping = true;
    try {
      const current = [...processes.values()].reverse();
      const terminate = (child,signal) => {
        if (child.pid) { try { process.kill(-child.pid,signal); } catch (error) { if (error.code !== 'ESRCH') throw error; } }
      };
      for (const child of current) terminate(child,'SIGTERM');
      if (current.length) {
        const deadline = Date.now()+2500;
        while (current.some(child => child.pid && child.exitCode === null && child.signalCode === null) && Date.now()<deadline) await delay(70);
        for (const child of current) terminate(child,'SIGKILL');
      }
      processes.clear();
      if (runtime) await rm(runtime,{recursive:true,force:true});
      runtime = undefined;
    } finally { stopping = false; }
  }
  function serial(task) {
    const next = (transition ?? Promise.resolve()).catch(() => {}).then(task);
    const done = next.finally(() => { if (transition === done) transition = undefined; });
    transition = done;
    return done;
  }
  async function safeBase() {
    const stat = await lstat(base);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) throw new Error('browser_storage_permissions');
    await access(base,2);
  }
  function live(name) {
    const child = processes.get(name);
    return Boolean(child?.pid && child.exitCode === null && child.signalCode === null);
  }

  return {
    start: () => serial(async () => {
      if (live('chromium') && live('Xvfb') && live('x11vnc') && live('websockify')) return;
      await cleanup();
      try {
        await safeBase();
        await privateDirectory(profile).catch(error => { if (error.code !== 'EEXIST') throw error; });
        const folder = await lstat(profile);
        if (!folder.isDirectory() || folder.uid !== process.getuid?.() || (folder.mode & 0o077)) throw new Error('browser_profile_permissions');
        runtime = await mkdtemp('/tmp/bastion-display-');
        const authority = join(runtime,'Xauthority');
        const env = {
          PATH:programs,HOME:runtime,TMPDIR:runtime,XDG_CACHE_HOME:runtime,XDG_CONFIG_HOME:runtime,
          XDG_RUNTIME_DIR:runtime,DISPLAY:display,XAUTHORITY:authority,LANG:'C.UTF-8',
        };
        await exec('xauth',['-f',authority,'add',display,'.',randomBytes(16).toString('hex')],{env,timeout:3000});
        await chmod(authority,0o600);
        run('Xvfb',[display,'-screen','0',dimensions,'-nolisten','tcp','-auth',authority],env);
        await ready(() => exec('xdpyinfo',[],{env,timeout:1000}).then(() => true,() => false));
        const vncSocket = join(runtime,'display.sock');
        run('x11vnc',['-display',display,'-auth',authority,'-unixsock',vncSocket,'-rfbport','0','-nopw','-forever',
          '-nosel','-noclipboard','-noxdamage'],env);
        await ready(() => lstat(vncSocket).then(stat => stat.isSocket(),() => false));
        run('websockify',['--unix-target',vncSocket,'127.0.0.1:' + bridgePort],env);
        await ready(() => tcp(bridgePort));
        run('chromium',['--user-data-dir=' + profile,'--no-first-run','--disable-sync','--disable-dev-shm-usage',
          '--disable-background-networking','--disable-component-update','--start-maximized','--password-store=basic','about:blank'],env);
        // Wait for a real X window. The process may exit after startup if its sandbox cannot initialize.
        await ready(() => exec('xdotool',['search','--onlyvisible','--class','chromium'],{env,timeout:1000}).then(() => true,() => false));
      } catch (error) { await cleanup(); throw error; }
    }),
    open: () => serial(async () => {
      if (!runtime || !live('chromium')) throw new Error('browser_not_started');
      const env = {PATH:programs,HOME:runtime,DISPLAY:display,XAUTHORITY:join(runtime,'Xauthority')};
      // Fixed keystrokes and fixed destination; there is no user-supplied command or URL.
      await exec('xdotool',['key','ctrl+l'],{env,timeout:3000});
      await exec('xdotool',['type','--clearmodifiers',chatgpt],{env,timeout:3000});
      await exec('xdotool',['key','Return'],{env,timeout:3000});
    }),
    stop: () => serial(cleanup),
    remove: () => serial(async () => {
      await cleanup();
      await safeBase();
      const stat = await lstat(profile).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (stat && (!stat.isDirectory() || stat.uid !== process.getuid?.())) throw new Error('browser_profile_permissions');
      if (stat) await rm(profile,{recursive:true,force:false});
    }),
    async status() {
      const [storage,mem,cpu,chrome] = await Promise.all([
        safeBase().then(() => statfs(base)).catch(() => undefined),
        readFile('/sys/fs/cgroup/memory.current','utf8').catch(() => ''),
        readFile('/sys/fs/cgroup/cpu.stat','utf8').catch(() => ''),
        readFile('/proc/' + (processes.get('chromium')?.pid ?? 'missing') + '/status','utf8').catch(() => ''),
      ]);
      const exists = storage ? await readdir(base).then(names => names.includes('profile'),() => false) : false;
      return {
        chromium:live('chromium'),display:live('Xvfb'),bridge:live('websockify') && await tcp(bridgePort),
        profile:exists,storage:storage ? storage.bavail*storage.bsize : null,
        memory:mem.trim() ? Number(mem.trim()) : null,
        chromiumRssKiB:Number(/^VmRSS:\s+(\d+)/m.exec(chrome)?.[1]) || null,
        cpuUsec:Number(/^usage_usec\s+(\d+)/m.exec(cpu)?.[1]) || null,
      };
    },
  };
}
