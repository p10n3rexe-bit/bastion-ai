import MarkdownIt from 'markdown-it';
import katex from 'katex';
import { chromium, type Browser } from 'playwright';
import type PptxGenJS from 'pptxgenjs';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { chartMarkup } from './chart.js';

const require = createRequire(import.meta.url);
const PowerPoint = require('pptxgenjs') as new () => PptxGenJS.default;
const katexPath = dirname(require.resolve('katex/dist/katex.min.css'));
let stylesheet: string | undefined;
type Theme = 'silver' | 'paper';
const themes = JSON.parse(readFileSync('assets/templates/themes.json','utf8')) as Record<Theme,{
  accent:string; background:string; ink:string;
}>;
function mathStyle() {
  if (stylesheet) return stylesheet;
  const fonts = new Map(readdirSync(join(katexPath, 'fonts')).filter(f => f.endsWith('.woff2'))
    .map(f => [f, readFileSync(join(katexPath, 'fonts', f)).toString('base64')]));
  stylesheet = readFileSync(join(katexPath, 'katex.min.css'), 'utf8')
    .replace(/url\(fonts\/([^)]+)\)/g, (_, name) => fonts.has(name) ? 'url(data:font/woff2;base64,' + fonts.get(name) + ')' : 'none');
  return stylesheet;
}

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;',
})[char]!);
const markdown = new MarkdownIt({ html: false, linkify: false, breaks: true });
markdown.disable(['image', 'link', 'autolink']);

markdown.inline.ruler.before('escape', 'bastion_math', (state, silent) => {
  const source = state.src.slice(state.pos);
  const match = /^(?:\$\$([\s\S]{1,2500}?)\$\$|\$([^$\n]{1,500}?)\$|\\\(([\s\S]{1,500}?)\\\)|\\\[([\s\S]{1,2500}?)\\\])/.exec(source);
  if (!match) return false;
  if (!silent) {
    const token = state.push('bastion_math', '', 0);
    token.content = match.slice(1).find(Boolean) ?? '';
    token.meta = !!(match[1] || match[4]);
  }
  state.pos += match[0].length;
  return true;
});
markdown.renderer.rules.bastion_math = (tokens, index) => {
  const token = tokens[index];
  try {
    return katex.renderToString(token.content, {
      trust: false, throwOnError: true, displayMode: Boolean(token.meta), maxExpand: 100, maxSize: 12,
    });
  } catch { return escapeHtml(token.content); }
};

const fence = markdown.renderer.rules.fence!;
markdown.renderer.rules.fence = (tokens,index,options,env,self) => {
  const token = tokens[index];
  if (token.info.trim() === 'chart') {
    const plot = chartMarkup(token.content,escapeHtml);
    if (plot) return plot;
  }
  return fence(tokens,index,options,env,self);
};

export function telegramText(content: string) {
  const tokens = markdown.parse(content,{});
  const inline = (children: typeof tokens) => children.map(token => {
    if (token.type === 'strong_open') return '<b>';
    if (token.type === 'strong_close') return '</b>';
    if (token.type === 'em_open') return '<i>';
    if (token.type === 'em_close') return '</i>';
    if (token.type === 'code_inline') return '<code>' + escapeHtml(token.content) + '</code>';
    if (['softbreak','hardbreak'].includes(token.type)) return '\n';
    return escapeHtml(token.content);
  }).join('');
  return tokens.map(token => {
    if (token.type === 'heading_open') return '<b>';
    if (token.type === 'heading_close') return '</b>\n\n';
    if (token.type === 'paragraph_close') return '\n\n';
    if (token.type === 'list_item_open') return '• ';
    if (token.type === 'inline') return inline(token.children ?? []);
    if (token.type === 'fence' || token.type === 'code_block') return '<pre>' + escapeHtml(token.content) + '</pre>\n';
    return '';
  }).join('').trim();
}

function documentHtml(content: string, theme: Theme) {
  const palette = themes[theme];
  return `<!doctype html><html lang="ru"><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';font-src data:">
  <style>${mathStyle()} @page{size:A4;margin:16mm}
  html{background:#fff;color:#${palette.ink};font:16px/1.6 system-ui,sans-serif}
  main{padding:24px;overflow-wrap:anywhere;border-top:4px solid ${'#' + palette.accent}}
  h1,h2,h3{line-height:1.16;break-after:avoid}
  blockquote{border-left:3px solid #2963ce;margin-left:0;padding:0 12px;color:#294462}
  pre,code{white-space:pre-wrap;background:#f0f3f8;border-radius:4px}
  th,td{border:1px solid #bec9d7;padding:7px}table{border-collapse:collapse;max-width:100%}
  tr,figure{break-inside:avoid}figure{margin:15px 0}figure svg{width:100%;max-height:230px}.katex-display{white-space:normal;overflow-wrap:anywhere;text-align:left}
  @media print{main{padding:0}a{color:inherit}}</style>
  <main>${markdown.render(content)}</main></html>`;
}

export class Renderer {
  private browser?: Promise<Browser>;
  constructor(private readonly executablePath?: string) {}
  private open() {
    return this.browser ??= chromium.launch({
      executablePath: this.executablePath || undefined, timeout: 20000,
      env: process.platform === 'win32'
        ? Object.fromEntries(['PATH','SystemRoot','WINDIR','TEMP','TMP','LOCALAPPDATA','USERPROFILE'].flatMap(key =>
            process.env[key] ? [[key,process.env[key]!]] : []))
        : { PATH: process.env.PATH || '/usr/bin:/bin', LANG: 'C.UTF-8' },
    })
      .then(browser => {
        browser.on('disconnected', () => { this.browser = undefined; });
        return browser;
      }).catch(error => { this.browser = undefined; throw error; });
  }
  async close() { await (await this.browser?.catch(() => undefined))?.close(); }
  async make(format: 'photo' | 'pdf' | 'presentation', content: string, signal: AbortSignal, theme: Theme = 'silver') {
    signal.throwIfAborted();
    if (format === 'presentation') return presentation(content, theme);
    const browser = await this.open();
    signal.throwIfAborted();
    const context = await browser.newContext({
      javaScriptEnabled: false, viewport: { width: 900, height: 1100 }, deviceScaleFactor: 1.4,
    });
    const onCancel = () => { void context.close().catch(() => {}); };
    signal.addEventListener('abort', onCancel, { once: true });
    try {
      signal.throwIfAborted();
      await context.route('**/*', route => route.abort());
      const page = await context.newPage();
      await page.setContent(documentHtml(content, theme), { timeout: 15000 });
      if (format === 'pdf') return [{ name: 'bastion.pdf', buffer: await page.pdf({ preferCSSPageSize: true, printBackground: true }) }];
      const bounds = await page.locator('main').boundingBox();
      const height = Math.ceil((bounds?.y ?? 0) + (bounds?.height ?? 1100)) + 8;
      if (height > 18000) throw new Error('render_too_large');
      const files = [];
      const cdp = await context.newCDPSession(page);
      const pageHeight = 1500;
      for (let top = 0; top < height; top += pageHeight) {
        signal.throwIfAborted();
        const { data } = await cdp.send('Page.captureScreenshot', {
          format: 'png', captureBeyondViewport: true,
          clip: { x: 0, y: top, width: 900, height: Math.min(pageHeight, height - top), scale: 1 },
        });
        files.push({ name: 'bastion-' + (files.length + 1) + '.png', buffer: Buffer.from(data, 'base64') });
      }
      return files;
    } finally {
      signal.removeEventListener('abort', onCancel);
      await context.close().catch(() => {});
    }
  }
}

async function presentation(content: string, theme: Theme) {
  const deck = new PowerPoint();
  deck.layout = 'LAYOUT_WIDE';
  deck.title = 'Bastion Studio';
  const lines = content.split('\n').map(line => line.replace(/^\s*[-*#]+\s*/, '').trim()).filter(Boolean);
  const firstHeading = content.split('\n').find(line => /^# /.test(line));
  const title = firstHeading?.slice(2) ?? 'Bastion Studio';
  const palette = themes[theme];
  const accent = palette.accent;
  const slide = deck.addSlide();
  slide.background = { color: '172334' };
  slide.addText(title.slice(0, 170), { x: 0.9, y: 1.5, w: 11.5, h: 2.8, fontSize: 38, bold: true, color: 'F5F8FF', fit: 'shrink' });
  const body = firstHeading ? lines.filter((line, index) => index !== lines.indexOf(title)) : lines;
  const sections: { title: string; text: string[] }[] = [];
  let section = { title, text: [] as string[] };
  for (const raw of content.split('\n')) {
    if (raw === firstHeading || !raw.trim()) continue;
    if (/^#{2,6}\s/.test(raw)) {
      if (section.text.length) sections.push(section);
      section = { title: raw.replace(/^#+\s+/, ''), text: [] };
    } else section.text.push(...(raw.replace(/^\s*[-*]\s+/, '').match(/.{1,140}(?:\s|$)|.{1,140}/gu) ?? []));
  }
  if (section.text.length) sections.push(section);
  if (!sections.length && body.length) sections.push({ title, text: body });
  for (const item of sections) {
    for (let index = 0; index < item.text.length; index += 7) {
      const page = deck.addSlide();
      page.background = { color: palette.background };
      page.addShape(deck.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 0.15, fill: { color: accent }, line: { color: accent } });
      page.addText(item.title.slice(0, 160), { x: 0.8, y: 0.55, w: 11.6, h: 1.05, fontSize: 26, bold: true, color: '152131', fit: 'shrink' });
      page.addText(item.text.slice(index, index + 7).join('\n'), { x: 0.85, y: 1.8, w: 11.5, h: 4.85, fontSize: 21, color: '26384F', fit: 'shrink', valign: 'top', breakLine: false });
    }
  }
  return [{ name: 'bastion.pptx', buffer: Buffer.from(await deck.write({ outputType: 'arraybuffer' }) as ArrayBuffer) }];
}
