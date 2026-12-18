import { createHash, randomBytes } from 'node:crypto';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createBrowserGateway, readGatewayOptions } from '../scripts/browser-gateway.mjs';

const origin = 'https://flashiq.bothost.tech';
const path = '/owner/browser';
const proxy = {host:'flashiq.bothost.tech','x-forwarded-proto':'https'};
const key = randomBytes(32).toString('base64url');

async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return (server.address() as AddressInfo).port;
}

it('isolates the OWNER gateway and checks pairing, CSRF, HTTP and WebSocket boundaries',async () => {
  let time = Date.now();
  const runtime = {
    start:vi.fn(async () => {}),open:vi.fn(async () => {}),stop:vi.fn(async () => {}),remove:vi.fn(async () => {}),
    status:vi.fn(async () => ({chromium:true,display:true,bridge:true,profile:true,memory:5000,cpuUsec:40,storage:9000})),
  };
  const website = createServer((req,res) => res.end(JSON.stringify({cookie:req.headers.cookie,forwarded:req.headers['x-forwarded-for']})));
  const backend = createServer();
  const upstreamSockets = new Set<import('node:net').Socket>();
  backend.on('upgrade',(req,socket) => {
    upstreamSockets.add(socket);
    socket.once('close',() => upstreamSockets.delete(socket));
    const hash = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: '+hash+'\r\n\r\n');
  });
  const [backendPort,socketPort] = await Promise.all([listen(website),listen(backend)]);
  const gateway = createBrowserGateway({origin,proxies:new Set(['127.0.0.1']),owner:'17',controlKey:key,
    backendPort,socketPort,runtime,now:()=>time,idleMs:5000});
  const [port,controlPort] = await Promise.all([listen(gateway.http),listen(gateway.control)]);
  const page = (suffix='',headers={},init?:RequestInit) => new Promise<Response>((resolve,reject) => {
    const req = request({hostname:'127.0.0.1',port,path:path+suffix,method:init?.method,headers:{...proxy,...headers,
      ...(init?.body && {'content-type':'application/x-www-form-urlencoded'})}},res => {
      const body:Buffer[] = [];
      res.on('data',chunk => body.push(chunk));
      res.once('end',() => {
        const headers = new Headers();
        for (let i=0;i<res.rawHeaders.length;i+=2) headers.append(res.rawHeaders[i],res.rawHeaders[i+1]);
        resolve(new Response([204,304].includes(res.statusCode!) ? null : Buffer.concat(body),{status:res.statusCode,headers}));
      });
    });
    req.once('error',reject);
    req.end(init?.body ? String(init.body) : undefined);
  });
  const action = (name:string,owner='17',secret=key) => fetch('http://127.0.0.1:'+controlPort+'/'+name,
    {method:'POST',headers:{authorization:'Bearer '+secret,'x-bastion-owner':owner}});
  const post = (suffix:string,cookie:string,payload:Record<string,string>,sentOrigin=origin) =>
    page(suffix,{cookie,origin:sentOrigin},{method:'POST',body:new URLSearchParams(payload)});
  function upgrade(headers: Record<string,string>) {
    return new Promise<{status?:number; socket?:import('node:net').Socket}>((resolve,reject) => {
      const connection = request({hostname:'127.0.0.1',port,path:path+'/ws',headers:{
        ...proxy,upgrade:'websocket',connection:'Upgrade','sec-websocket-version':'13',
        'sec-websocket-key':randomBytes(16).toString('base64'),...headers,
      }});
      connection.on('upgrade',(res,socket)=>resolve({status:res.statusCode,socket}));
      connection.on('response',res=>{res.resume();resolve({status:res.statusCode});});
      connection.on('error',reject);
      connection.end();
    });
  }
  let viewer: import('node:net').Socket | undefined;
  try {
    expect((await page('',{'x-forwarded-proto':'http'})).status).toBe(403);
    expect((await action('start','18')).status).toBe(403);
    expect((await action('start','17','wrong')).status).toBe(403);
    expect(runtime.start).not.toHaveBeenCalled();
    expect((await action('start')).status).toBe(200);
    expect(await upgrade({origin})).toMatchObject({status:403});
    expect((await page('/viewer.js')).status).toBe(403);
    const landing = await page();
    const browser = landing.headers.getSetCookie()[0].split(';')[0];
    const formCsrf = (await landing.text()).match(/name="csrf" content="([^"]+)"/)![1];
    const {code,url} = await (await action('pair')).json();
    expect(url).toBe(origin+path);
    expect((await post('/pair',browser,{csrf:formCsrf,code},'https://example.test')).status).toBe(403);
    expect((await post('/pair',browser,{csrf:'wrong',code})).status).toBe(403);
    const paired = await post('/pair',browser,{csrf:formCsrf,code});
    expect(paired.status).toBe(303);
    expect(paired.headers.getSetCookie()[0]).toMatch(/Secure; HttpOnly; SameSite=Strict/);
    const session = paired.headers.getSetCookie()[0].split(';')[0];
    expect((await post('/pair',browser,{csrf:formCsrf,code})).status).toBe(403);
    const activePage = await page('',{cookie:session});
    const csrf = (await activePage.text()).match(/name="csrf" content="([^"]+)"/)![1];
    expect((await page('/viewer.js',{cookie:session})).status).toBe(200);
    expect((await page('/assets/core/../../secret.json',{cookie:session})).status).toBe(404);
    expect(await upgrade({origin:'https://example.test',cookie:session})).toMatchObject({status:403});
    const valid = await upgrade({origin,cookie:session});
    expect(valid.status).toBe(101);
    viewer = valid.socket;
    expect(await upgrade({origin,cookie:session})).toMatchObject({status:409});
    const publicResponse = await fetch('http://127.0.0.1:'+port+'/healthz',{headers:{...proxy,cookie:session,'x-forwarded-for':'192.0.2.19'}});
    expect(await publicResponse.json()).toEqual({forwarded:'192.0.2.19'});
    time += 4500;
    expect((await post('/activity',session,{csrf})).status).toBe(204);
    time += 4500;
    expect((await page('/viewer.js',{cookie:session})).status).toBe(200);
    time += 1000;
    expect((await page('/viewer.js',{cookie:session})).status).toBe(403);
    expect(runtime.stop).toHaveBeenCalled();
    expect(await upgrade({origin,cookie:session})).toMatchObject({status:403});
    expect((await action('remove','18')).status).toBe(403);
    expect((await action('remove')).status).toBe(200);
    expect(runtime.remove).toHaveBeenCalledExactlyOnceWith();
  } finally {
    viewer?.destroy();
    await gateway.close();
    for (const socket of upstreamSockets) socket.destroy();
    backend.close();
    website.close();
    website.closeAllConnections();
  }
});

it('requires a valid HTTPS origin and explicit proxy addresses',() => {
  const env = {PUBLIC_BASE_URL:origin,OWNER_TELEGRAM_ID:'17',BASTION_BROWSER_CONTROL_KEY:key};
  expect(() => readGatewayOptions(env)).toThrow();
  expect(() => readGatewayOptions({...env,BASTION_BROWSER_PROXY_IPS:'127.0.0.1',PUBLIC_BASE_URL:'http://flashiq.bothost.tech'})).toThrow();
  expect(readGatewayOptions({...env,BASTION_BROWSER_PROXY_IPS:'127.0.0.1'}).proxies.has('127.0.0.1')).toBe(true);
});
