import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { createServer, request } from 'node:http';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { browserRuntime, bridgePort } from './browser-runtime.mjs';

const base = '/owner/browser';
const pendingCookie = '__Host-bastion-pair';
const sessionCookie = '__Host-bastion-browser';
const token = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest();
const validToken = /^[A-Za-z0-9_-]{43}$/;
const fixedHeaders = {
  'cache-control':'no-store','referrer-policy':'no-referrer','x-frame-options':'DENY',
  'x-content-type-options':'nosniff','strict-transport-security':'max-age=31536000',
  'permissions-policy':'camera=(), microphone=(), geolocation=(), usb=()',
};
function send(res,status,body='',headers={}) {
  res.writeHead(status,{...fixedHeaders,'content-type':'text/plain; charset=utf-8',...headers}).end(body);
}
const cookie = (name,value,age) => name + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + age;
function getCookie(req,name) {
  const values = (req.headers.cookie ?? '').split(';').map(value => value.trim()).filter(value => value.startsWith(name+'='));
  const value = values.length === 1 ? values[0].slice(name.length+1) : '';
  return validToken.test(value) ? value : '';
}
function safeEqual(a,b) { return timingSafeEqual(digest(a),digest(b)); }
async function form(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return undefined;
  let length = 0;
  let data = '';
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 1024) return undefined;
    data += chunk;
  }
  return new URLSearchParams(data);
}
function layout(body,nonce) {
  return ['<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="csrf" content="' + nonce + '"><link rel="stylesheet" href="' + base + '/ui.css"><title>Bastion Browser</title>',
    '<body><main><h1>Bastion Browser</h1>',body,'</main></body></html>'].join('');
}
function htmlHeaders(origin) {
  return {'content-type':'text/html; charset=utf-8','content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; worker-src 'self' blob:; connect-src 'self' " +
    origin.replace(/^https:/,'wss:') + "; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'"};
}
const css = 'color-scheme:dark;'; // Kept with the gateway so the public website does not load owner assets.
const stylesheet = ':root{'+css+'background:#101010;color:#f2f2f2;font:16px system-ui}body{margin:0}main{max-width:76rem;margin:auto;padding:1rem}h1{font-size:clamp(1.3rem,5vw,2rem)}form{display:flex;flex-wrap:wrap;gap:.65rem;align-items:center}input,button{box-sizing:border-box;color:inherit;background:#191919;border:1px solid #555;border-radius:.5rem;padding:.7rem;font:inherit;min-height:44px}button{cursor:pointer}button:focus-visible,input:focus-visible{outline:2px solid #aaa}p{color:#bbb}#screen{border:1px solid #444;border-radius:.5rem;overflow:hidden;height:min(70dvh,780px);margin-top:1rem;background:#191919}';
const viewer = `import RFB from '${base}/assets/core/rfb.js';
const screen = document.querySelector('#screen');
const status = document.querySelector('#status');
const csrf = document.querySelector('meta[name=csrf]').content;
const rfb = new RFB(screen,'wss://' + location.host + '${base}/ws');
rfb.scaleViewport = true;
rfb.resizeSession = false;
rfb.addEventListener('connect',() => status.textContent = 'Удалённый экран подключён.');
rfb.addEventListener('disconnect',() => status.textContent = 'Экран отключён. Откройте сеанс заново через Telegram.');
rfb.addEventListener('credentialsrequired',() => rfb.disconnect());
let last = 0;
function activity(event) {
  if (!event.isTrusted || Date.now()-last < 1500) return;
  last = Date.now();
  fetch('${base}/activity',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrf})}).catch(() => {});
}
for (const name of ['pointerdown','keydown','touchstart','wheel']) screen.addEventListener(name,activity,{capture:true,passive:true});
const keyboard = document.querySelector('#keyboard');
document.querySelector('#focus-keyboard').addEventListener('click',() => keyboard.focus());
for (const name of ['paste','copy','cut','drop']) keyboard.addEventListener(name,event => event.preventDefault());
keyboard.addEventListener('input',event => {
  for (const char of keyboard.value) {
    const point = char.codePointAt(0);
    rfb.sendKey(point <= 255 ? point : 0x01000000 | point);
  }
  keyboard.value = '';
  activity(event);
});
for (const [label,keysym,key] of [['enter',0xff0d,'Enter'],['backspace',0xff08,'Backspace']]) {
  const send = event => { rfb.sendKey(keysym,key); activity(event); };
  document.querySelector('#'+label).addEventListener('click',send);
  keyboard.addEventListener('keydown',event => {
    if (event.key === key) { event.preventDefault(); send(event); }
  });
}
`;

function proxy(req,res,port,proxies) {
  // The backend serves only public pages. Owner cookies and Authorization never cross this boundary.
  const headers = {...req.headers};
  for (const field of ['cookie','authorization','connection','upgrade','proxy-authorization','transfer-encoding']) delete headers[field];
  const peer = (req.socket.remoteAddress ?? '').replace(/^::ffff:/i,'');
  const forwarded = String(headers['x-forwarded-for'] ?? '').split(',').at(-1)?.trim().replace(/^::ffff:/i,'');
  headers['x-forwarded-for'] = proxies.has(peer) && isIP(forwarded) ? forwarded : peer;
  const downstream = request({hostname:'127.0.0.1',port,path:req.url,method:req.method,headers},upstream => {
    res.writeHead(upstream.statusCode ?? 502,upstream.headers);
    upstream.pipe(res);
  });
  downstream.once('error',() => { if (!res.headersSent) send(res,502,'Public website unavailable'); else res.destroy(); });
  downstream.setTimeout(15000,() => downstream.destroy());
  res.once('close',() => downstream.destroy());
  req.pipe(downstream);
}

export function createBrowserGateway(options) {
  const { origin, proxies, owner, controlKey, backendPort, runtime = browserRuntime(),
    assets = '/usr/share/novnc', idleMs = 300000, lifetimeMs = 1800000, pairingMs = 120000, now = Date.now,
    socketPort = bridgePort } = options;
  const host = new URL(origin).host;
  const csrfKey = randomBytes(32);
  const proof = value => createHmac('sha256',csrfKey).update(value).digest('base64url');
  let pairing, session, viewSocket;
  let startedAt;
  let pendingStop;
  let previousCpu;
  let generation = 0;
  let cpuPercent = null;
  let stopping = false;
  function detach() { viewSocket?.destroy(); viewSocket = undefined; }
  function forgetPairing() { pairing = undefined; }
  async function revoke() {
    generation++;
    forgetPairing();
    session = undefined;
    startedAt = undefined;
    detach();
    if (!pendingStop) pendingStop = Promise.resolve(runtime.stop()).finally(() => { pendingStop = undefined; });
    await pendingStop;
  }
  function secure(req) {
    return req.headers.host === host && req.headers['x-forwarded-proto'] === 'https' &&
      proxies.has((req.socket.remoteAddress ?? '').replace(/^::ffff:/,''));
  }
  function allowedOrigin(req) { return req.headers.origin === origin; }
  function active(req) {
    const value = getCookie(req,sessionCookie);
    if (!session || !value || session.stopAt <= now() || session.idleUntil <= now() || !safeEqual(value,session.value)) return undefined;
    return session;
  }
  async function expire() {
    if (pairing?.expires <= now()) forgetPairing();
    if ((session && (session.stopAt <= now() || session.idleUntil <= now())) ||
        (!session && startedAt !== undefined && now()-startedAt >= idleMs)) await revoke();
  }
  const clock = setInterval(() => { void expire().catch(() => {}); },1000);
  clock.unref();
  const screen = '<p id="status" role="status">Подключение к удалённому экрану…</p><div id="screen" aria-label="Удалённый экран"></div>' +
    '<p><button id="focus-keyboard" type="button">Клавиатура</button> <input id="keyboard" type="password" aria-label="Передать ввод в браузер" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"> <button id="enter" type="button">Enter</button> <button id="backspace" type="button">⌫</button></p>' +
    '<form method="post" action="' + base + '/logout"><input type="hidden" name="csrf" value="%CSRF%"><button>Завершить сессию</button></form>' +
    '<script type="module" src="' + base + '/viewer.js"></script>';
  const signin = '<p>Запросите код в Telegram в OWNER EDITION → Bastion Browser → Открыть удалённый экран.</p>' +
    '<form method="post" action="' + base + '/pair"><label for="code">Код из Telegram</label><input id="code" name="code" inputmode="numeric" pattern="[0-9]{10}" maxlength="10" required>' +
    '<input type="hidden" name="csrf" value="%CSRF%"><button>Открыть экран</button></form>';

  async function handle(req,res) {
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) return send(res,400);
    const path = req.url.split('?')[0];
    if (path !== base && !path.startsWith(base+'/')) return proxy(req,res,backendPort,proxies);
    if (!secure(req) || stopping) return send(res,403,'Secure owner endpoint unavailable');
    await expire();
    const method = req.method;
    const authorized = active(req);
    if (method === 'GET' && path === base) {
      if (authorized) return send(res,200,layout(screen.replace('%CSRF%',authorized.csrf),authorized.csrf),htmlHeaders(origin));
      const browser = getCookie(req,pendingCookie) || token();
      const csrf = proof(browser);
      return send(res,200,layout(signin.replace('%CSRF%',csrf),csrf),
        {...htmlHeaders(origin),'set-cookie':cookie(pendingCookie,browser,300)});
    }
    if (method === 'GET' && path === base+'/ui.css') return send(res,200,stylesheet,{'content-type':'text/css; charset=utf-8'});
    if (method === 'POST' && path === base+'/pair') {
      if (!allowedOrigin(req)) return send(res,403);
      const data = await form(req);
      const browser = getCookie(req,pendingCookie);
      if (!browser || !data || !safeEqual(data.get('csrf') ?? '',proof(browser)) ||
          !pairing || pairing.expires <= now()) return send(res,403,'Код недоступен. Запросите новый в Telegram.');
      const submitted = data.get('code') ?? '';
      if (!/^\d{10}$/.test(submitted) || !safeEqual(submitted,pairing.code)) {
        if (--pairing.attempts <= 0) forgetPairing();
        return send(res,403,'Код отклонён. Вернитесь на предыдущую страницу.');
      }
      forgetPairing();
      detach();
      session = {value:token(),csrf:token(),idleUntil:now()+idleMs,stopAt:now()+lifetimeMs};
      return send(res,303,'',{location:base,'set-cookie':[cookie(sessionCookie,session.value,Math.ceil(lifetimeMs/1000)),cookie(pendingCookie,'',0)]});
    }
    if (!authorized) return send(res,403);
    if (method === 'POST' && [base+'/activity',base+'/logout'].includes(path)) {
      if (!allowedOrigin(req)) return send(res,403);
      const data = await form(req);
      if (active(req) !== authorized || !data || !safeEqual(data.get('csrf') ?? '',authorized.csrf)) return send(res,403);
      if (path.endsWith('/activity')) { authorized.idleUntil = now()+idleMs; return send(res,204); }
      await revoke();
      return send(res,303,'',{location:base,'set-cookie':cookie(sessionCookie,'',0)});
    }
    if (method === 'GET' && path === base+'/viewer.js') return send(res,200,viewer,{'content-type':'text/javascript; charset=utf-8'});
    if (method === 'GET' && path.startsWith(base+'/assets/')) {
      const file = path.slice((base+'/assets/').length);
      if (!/^(core|vendor)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.js$/.test(file)) return send(res,404);
      const content = await readFile(assets+'/'+file).catch(() => undefined);
      if (content) return send(res,200,content,{'content-type':'text/javascript; charset=utf-8'});
    }
    return send(res,404);
  }

  const http = createServer({maxHeaderSize:8192,requestTimeout:12000},(req,res) => {
    void handle(req,res).catch(() => { if (!res.headersSent) send(res,503,'Service unavailable'); else res.destroy(); });
  });
  http.headersTimeout = 8000;
  http.on('upgrade',(req,socket,head) => {
    socket.on('error',() => socket.destroy());
    const reject = code => socket.end('HTTP/1.1 ' + code + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    if (!secure(req) || !allowedOrigin(req) || req.url !== base+'/ws' || !active(req) || stopping ||
      req.headers.upgrade?.toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13' ||
      !/^[A-Za-z0-9+/]{22}==$/.test(req.headers['sec-websocket-key'] ?? '') ||
      ![undefined,'binary'].includes(req.headers['sec-websocket-protocol'])) return reject('403 Forbidden');
    if (viewSocket) return reject('409 Conflict');
    viewSocket = socket;
    const link = request({hostname:'127.0.0.1',port:socketPort,method:'GET',path:'/',headers:{
      connection:'Upgrade',upgrade:'websocket','sec-websocket-version':'13',
      'sec-websocket-key':req.headers['sec-websocket-key'],...(req.headers['sec-websocket-protocol'] && {'sec-websocket-protocol':'binary'}),
    }});
    link.setTimeout(3500,() => link.destroy());
    socket.once('close',() => { if (viewSocket === socket) viewSocket = undefined; link.destroy(); });
    link.once('error',() => { if (!socket.destroyed) reject('502 Bad Gateway'); });
    link.once('response',response => { response.resume(); reject('502 Bad Gateway'); });
    link.once('upgrade',(response,upstream,extra) => {
      upstream.on('error',() => socket.destroy());
      if (socket.destroyed || !active(req) || response.statusCode !== 101 || !response.headers['sec-websocket-accept']) {
        upstream.destroy(); socket.destroy(); return;
      }
      upstream.setTimeout(0);
      const protocol = response.headers['sec-websocket-protocol'] === 'binary' ? '\r\nSec-WebSocket-Protocol: binary' : '';
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' +
        response.headers['sec-websocket-accept'] + protocol + '\r\n\r\n');
      if (extra.length) socket.write(extra);
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
      socket.once('close',() => upstream.destroy());
      upstream.once('close',() => socket.destroy());
    });
    link.end();
  });

  async function controlAction(req,res) {
    if (stopping || req.method !== 'POST' || req.headers['x-bastion-owner'] !== owner ||
        !safeEqual(req.headers.authorization ?? '','Bearer '+controlKey)) return send(res,403);
    await expire();
    const action = req.url;
    const epoch = generation;
    let result = {};
    if (action === '/pair') {
      const state = await runtime.status();
      if (epoch !== generation || !state.chromium || !state.bridge) return send(res,409);
      const code = String(randomInt(1000000000,10000000000));
      pairing = {code,expires:now()+pairingMs,attempts:5};
      result = {code,url:origin+base};
    } else if (action === '/start') {
      await pendingStop;
      await runtime.start();
      if (epoch === generation) startedAt = now();
    } else if (action === '/open') await runtime.open();
    else if (action === '/stop' || action === '/end') await revoke();
    else if (action === '/remove') { await revoke(); await runtime.remove(); }
    else if (action === '/status') {
      const status = await runtime.status();
      const time = now();
      if (previousCpu && time > previousCpu.time && status.cpuUsec !== null && previousCpu.usec !== null) {
        cpuPercent = Math.round(Math.max(0,status.cpuUsec-previousCpu.usec)/(time-previousCpu.time)/10);
      }
      previousCpu = {time,usec:status.cpuUsec};
      result = {...status,cpuPercent,viewer:Boolean(viewSocket)};
    } else return send(res,404);
    return send(res,200,JSON.stringify(result),{'content-type':'application/json; charset=utf-8'});
  }
  const control = createServer({maxHeaderSize:4096,requestTimeout:5000},(req,res) => {
    void controlAction(req,res).catch(() => send(res,503,'Browser operation unavailable'));
  });
  return {http,control,async close() {
    stopping = true;
    clearInterval(clock);
    http.close();
    control.close();
    http.closeAllConnections();
    control.closeAllConnections();
    await revoke();
  }};
}

export function readGatewayOptions(env) {
  const publicUrl = new URL(env.PUBLIC_BASE_URL);
  const proxies = new Set((env.BASTION_BROWSER_PROXY_IPS ?? '').split(',').map(ip=>ip.trim().replace(/^::ffff:/i,'')).filter(Boolean));
  if (publicUrl.protocol !== 'https:' || publicUrl.href !== publicUrl.origin+'/' ||
      !proxies.size || [...proxies].some(ip => !isIP(ip)) || !/^\d{1,16}$/.test(env.OWNER_TELEGRAM_ID ?? '') ||
      !validToken.test(env.BASTION_BROWSER_CONTROL_KEY ?? '')) throw new Error('Invalid browser gateway configuration');
  return {origin:publicUrl.origin,proxies,owner:env.OWNER_TELEGRAM_ID,controlKey:env.BASTION_BROWSER_CONTROL_KEY,backendPort:39090};
}
