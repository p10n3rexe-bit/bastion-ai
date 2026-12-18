import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer, request } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { createBrowserGateway } from './browser-gateway.mjs';
import { browserRuntime } from './browser-runtime.mjs';

const actualLimit = Number((await readFile('/sys/fs/cgroup/memory.max','utf8')).trim());
const expected = Number(process.env.BASTION_EXPECT_MEMORY ?? 0);
if (expected) assert.equal(actualLimit,expected,'The Docker RAM limit must match the requested limit');
const baseline = Number((await readFile('/sys/fs/cgroup/memory.current','utf8')).trim());
const directory = await mkdtemp('/tmp/bastion-browser-smoke-');
const runtime = browserRuntime(directory,process.env.BASTION_SMOKE_PROGRAMS ?? '/usr/bin:/bin');
const secret = randomBytes(32).toString('base64url');
const website = createServer((_req,res)=>res.end('BASTION WEB'));
const origin = 'https://flashiq.bothost.tech';
async function listen(server) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return server.address().port;
}
const backendPort = await listen(website);
const gateway = createBrowserGateway({origin,backendPort,owner:'17',controlKey:secret,proxies:new Set(['127.0.0.1']),
  runtime,assets:process.env.BASTION_SMOKE_NOVNC ?? '/usr/share/novnc'});
const [web,control] = await Promise.all([listen(gateway.http),listen(gateway.control)]);
const action = async name => {
  const response = await fetch('http://127.0.0.1:'+control+'/'+name,{method:'POST',
    headers:{authorization:'Bearer '+secret,'x-bastion-owner':'17'}});
  if (!response.ok) throw new Error('Browser operation failed: '+name);
  return response.json();
};
const headers = {host:'flashiq.bothost.tech','x-forwarded-proto':'https'};
const page = (suffix='',extra={},init={}) => new Promise((resolve,reject) => {
  const req = request({hostname:'127.0.0.1',port:web,path:'/owner/browser'+suffix,method:init.method,headers:{
    ...headers,...extra,...(init.body && {'content-type':'application/x-www-form-urlencoded'}),
  }},res => {
    const pieces = [];
    res.on('data',piece => pieces.push(piece));
    res.once('end',() => {
      const headers = new Headers();
      for (let i=0;i<res.rawHeaders.length;i+=2) headers.append(res.rawHeaders[i],res.rawHeaders[i+1]);
      resolve(new Response(Buffer.concat(pieces),{status:res.statusCode,headers}));
    });
  });
  req.once('error',reject);
  req.end(init.body ? String(init.body) : undefined);
});
const cookie = response => response.headers.getSetCookie()[0].split(';')[0];
try {
  assert.equal((await action('status')).chromium,false);
  await runtime.start();
  const status = await action('status');
  assert.equal(status.chromium,true);
  assert.equal(status.display,true);
  assert.equal(status.bridge,true);
  assert.equal(status.profile,true);
  const grant = await action('pair');
  const landing = await page();
  const pending = cookie(landing);
  const csrf = (await landing.text()).match(/name="csrf" content="([^"]+)"/)[1];
  const paired = await page('/pair',{origin,cookie:pending},{method:'POST',body:new URLSearchParams({csrf,code:grant.code})});
  assert.equal(paired.status,303);
  const authorized = cookie(paired);
  assert.equal((await page('/assets/core/rfb.js',{cookie:authorized})).status,200);
  const websocketKey = randomBytes(16).toString('base64');
  await new Promise((resolve,reject) => {
    const link = request({hostname:'127.0.0.1',port:web,path:'/owner/browser/ws',headers:{
      ...headers,origin,cookie:authorized,connection:'Upgrade',upgrade:'websocket','sec-websocket-version':'13',
      'sec-websocket-key':websocketKey,'sec-websocket-protocol':'binary',
    }});
    const timer = setTimeout(()=>link.destroy(new Error('WebSocket greeting timeout')),5000);
    link.once('response',response=>{response.resume();clearTimeout(timer);reject(new Error('WebSocket refused: '+response.statusCode));});
    link.once('error',error=>{clearTimeout(timer);reject(error);});
    link.once('upgrade',(response,socket,head)=>{
      const accept = createHash('sha1').update(websocketKey+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      assert.equal(response.headers['sec-websocket-accept'],accept);
      const consume = bytes => {
        if (!bytes.includes('RFB 003.')) return;
        clearTimeout(timer);
        socket.destroy();
        resolve();
      };
      socket.on('data',consume);
      socket.once('error',reject);
      socket.once('close',()=>{clearTimeout(timer);reject(new Error('WebSocket closed before RFB greeting'));});
      consume(head);
    });
    link.end();
  });
  await delay(500);
  const measured = await action('status');
  await action('stop');
  assert.equal((await action('status')).profile,true);
  const marker = join(directory,'profile','smoke-marker');
  await writeFile(marker,'persistent');
  await runtime.start();
  assert.equal(await readFile(marker,'utf8'),'persistent');
  await action('remove');
  assert.equal((await action('status')).profile,false);
  console.info(JSON.stringify({limitBytes:actualLimit,baselineBytes:baseline,
    containerBytes:measured.memory,chromiumRssKiB:measured.chromiumRssKiB,cpuPercent:measured.cpuPercent,websocket:'RFB greeting verified'}));
} finally {
  await gateway.close();
  website.closeAllConnections();
  website.close();
  await rm(directory,{recursive:true,force:true});
}
