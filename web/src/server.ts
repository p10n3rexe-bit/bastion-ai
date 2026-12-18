import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { brotliCompressSync, gzipSync, constants } from 'node:zlib';
import { html, link, escape, publicPaths, type PublicPath } from './pages.ts';
import { readWebConfig, type WebConfig } from './config.ts';
import { oauthStatus } from './oauth.ts';
import type { Lang } from './copy.ts';

type Body = { data:Buffer; gzip?:Buffer; br?:Buffer; type:string; etag:string; cache:string };
const layouts = ['ru','en'] as const;
const publicFiles: Record<string,string> = {
  'site.css':'text/css; charset=utf-8','mark.svg':'image/svg+xml','fortress.webp':'image/webp',
  'manrope-latin.woff2':'font/woff2','manrope-cyrillic.woff2':'font/woff2','OFL-Manrope.txt':'text/plain; charset=utf-8',
};
const media = 'public, max-age=86400';
const pageCache = 'public, max-age=0, must-revalidate';
const staticDir = new URL('../public/',import.meta.url);
const iconsDir = new URL('../../assets/icons/',import.meta.url);
const health = JSON.stringify({status:'ok', service:'bastion-web'});
const requestsPerMinute = 240;
const authPerMinute = 20;
const knownPaths: ReadonlySet<string> = new Set(publicPaths);
const authPaths = new Set(['/auth/openai/start','/auth/openai/callback','/auth/openai/status']);

function body(input:string|Buffer, type:string, cache:string) {
  const data = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const etag = 'W/"' + createHash('sha256').update(data).digest('hex').slice(0,20) + '"';
  return {data,type,cache,etag,...(data.length > 512 && /^(text\/|image\/svg)/.test(type) ? {
    gzip:gzipSync(data,{level:6}),
    br:brotliCompressSync(data,{params:{[constants.BROTLI_PARAM_QUALITY]:5}}),
  } : {})} satisfies Body;
}
function chooseEncoding(header:string|undefined, value:Body) {
  const accepted = new Map((header ?? '').toLowerCase().split(',').map(part => {
    const [encoding,quality] = part.trim().split(';');
    return [encoding,quality ? Number(quality.trim().replace(/^q=/,'')) : 1] as const;
  }));
  const br = value.br ? accepted.get('br') ?? accepted.get('*') ?? 0 : 0;
  const gz = value.gzip ? accepted.get('gzip') ?? accepted.get('*') ?? 0 : 0;
  return br > 0 && br >= gz ? 'br' : gz > 0 ? 'gzip' : undefined;
}
function send(req:IncomingMessage,res:ServerResponse,status:number,value:Body,conditional=true) {
  res.setHeader('content-type',value.type);
  res.setHeader('cache-control',value.cache);
  if (conditional) res.setHeader('etag',value.etag);
  if (value.gzip || value.br) res.setHeader('vary','Accept-Encoding');
  if (conditional && status === 200 && req.headers['if-none-match']?.split(',').some(tag=>tag.trim() === value.etag || tag.trim() === '*')) {
    res.writeHead(304).end();
    return;
  }
  const encoding = chooseEncoding(req.headers['accept-encoding'],value);
  if (encoding) res.setHeader('content-encoding',encoding);
  const data = encoding === 'br' ? value.br! : encoding === 'gzip' ? value.gzip! : value.data;
  res.setHeader('content-length',data.length);
  res.writeHead(status).end(req.method === 'HEAD' ? undefined : data);
}
function plain(req:IncomingMessage,res:ServerResponse,status:number,text:string) {
  send(req,res,status,body(text,'text/plain; charset=utf-8','no-store'),false);
}
function rateLimiter() {
  const clients = new Map<string,{window:number; normal:number; auth:number}>();
  let window = -1;
  let total = 0;
  return (key:string, auth:boolean, now = Date.now()) => {
    const minute = Math.floor(now/60000);
    if (minute !== window) { clients.clear(); window = minute; total = 0; }
    total++;
    const entry = clients.get(key) ?? {window:minute,normal:0,auth:0};
    if (!clients.has(key) && clients.size >= 4096) return false;
    clients.set(key,entry);
    return total <= 15000 && (auth ? ++entry.auth <= authPerMinute : ++entry.normal <= requestsPerMinute);
  };
}
function address(req:IncomingMessage,settings:WebConfig) {
  const remote = (req.socket.remoteAddress || 'unknown').replace(/^::ffff:/i,'');
  if (!settings.proxy.has(remote)) return remote;
  const header = req.headers['x-forwarded-for'];
  const last = typeof header === 'string' ? header.split(',').at(-1)?.trim().replace(/^::ffff:/i,'') : undefined;
  return last && isIP(last) ? last : remote;
}
function headers(res:ServerResponse, production:boolean) {
  res.setHeader('content-security-policy',"default-src 'none'; script-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'none'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'");
  res.setHeader('referrer-policy','no-referrer');
  res.setHeader('x-content-type-options','nosniff');
  res.setHeader('x-frame-options','DENY');
  res.setHeader('permissions-policy','camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('cross-origin-opener-policy','same-origin');
  if (production) res.setHeader('strict-transport-security','max-age=31536000');
}
export function createWebServer(settings:WebConfig = readWebConfig()) {
  const assets: Record<string,string> = {};
  const files = new Map<string,Body>();
  for (const [name,type] of Object.entries(publicFiles)) {
    const content = readFileSync(new URL(name, staticDir));
    const value = body(content,type,media);
    files.set('/static/' + name,value);
    const digest = value.etag.slice(3,-1);
    const info = '/static/v/' + digest + '/' + name;
    files.set(info,{...value,cache:'public, max-age=31536000, immutable'});
    assets[name] = info;
  }
  for (const name of readdirSync(iconsDir)) {
    if (/^[a-z_]+\.svg$/.test(name)) {
      files.set('/static/icons/' + name,body(readFileSync(new URL(name,iconsDir)),'image/svg+xml',media));
    }
  }
  const pages = new Map<string,Body>();
  for (const lang of layouts) {
    for (const path of [...publicPaths,'404'] as const) {
      pages.set(lang + path,body(html({lang,path,settings,assets}),'text/html; charset=utf-8',path === '404' ? 'no-store' : pageCache));
    }
  }
  const robots = body(settings.base ? 'User-agent: *\nAllow: /\nDisallow: /auth/\nSitemap: ' + settings.base + '/sitemap.xml\n'
    : 'User-agent: *\nDisallow: /\n','text/plain; charset=utf-8',pageCache);
  const sitemap = settings.base ? body('<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">' +
    publicPaths.flatMap(path=>layouts.map(lang=>'<url><loc>' + escape(settings.base! + link(path,lang)) + '</loc>' +
      (['ru','en','x-default'] as const).map(locale=>'<xhtml:link rel="alternate" hreflang="' + locale + '" href="' +
        escape(settings.base! + link(path,locale === 'en' ? 'en':'ru')) + '"/>').join('') + '</url>')).join('') +
    '</urlset>','text/xml; charset=utf-8',pageCache) : undefined;
  const healthBody = body(health,'application/json; charset=utf-8','no-store');
  const oauthBody = body(JSON.stringify(oauthStatus),'application/json; charset=utf-8','no-store');
  const limited = rateLimiter();

  const server = createServer({maxHeaderSize:8192,requestTimeout:10000,headersTimeout:8000,keepAliveTimeout:5000},(req,res) => {
    headers(res,Boolean(settings.base));
    const target = req.url ?? '';
    // Match original paths against fixed routes, with no decoding or filesystem lookups.
    if (!target.startsWith('/') || target.startsWith('//') || target.length > 4096 || /[\\#\u0000-\u0020\u007f]/.test(target)) {
      return plain(req,res,400,'Bad request');
    }
    const queryAt = target.indexOf('?');
    const pathname = queryAt === -1 ? target : target.slice(0,queryAt);
    const search = new URLSearchParams(queryAt === -1 ? '' : target.slice(queryAt+1));
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow','GET, HEAD');
      return plain(req,res,405,'Method not allowed');
    }
    if (pathname === '/healthz' && !search.size) return send(req,res,200,healthBody,false);
    if (!limited(address(req,settings),authPaths.has(pathname))) {
      res.setHeader('retry-after',Math.max(1,60 - Math.floor(Date.now()/1000)%60));
      return plain(req,res,429,'Too many requests');
    }
    if (authPaths.has(pathname)) {
      // Neither environment flags nor query parameters can enable a route.
      // An approved, reviewed server-side adapter is a separate future change.
      res.setHeader('x-robots-tag','noindex');
      return send(req,res,pathname.endsWith('/status') ? 200 : 503,oauthBody,false);
    }
    if (pathname === '/robots.txt' && !search.size) return send(req,res,200,robots);
    if (pathname === '/sitemap.xml' && !search.size) {
      return sitemap ? send(req,res,200,sitemap) : plain(req,res,503,'Public origin not configured');
    }
    if (!search.size && files.has(pathname)) return send(req,res,200,files.get(pathname)!);

    const requestedLang = search.get('lang');
    if (search.size && (search.size !== 1 || (requestedLang !== 'ru' && requestedLang !== 'en'))) {
      if (knownPaths.has(pathname)) return plain(req,res,400,'Invalid page parameters');
    }
    const lang:Lang = requestedLang === 'en' ? 'en' : 'ru';
    const page = knownPaths.has(pathname) ? pathname as PublicPath : '404';
    res.setHeader('content-language',lang);
    return send(req,res,page === '404' ? 404 : 200,pages.get(lang+page)!);
  });
  server.maxRequestsPerSocket = 100;
  return server;
}
