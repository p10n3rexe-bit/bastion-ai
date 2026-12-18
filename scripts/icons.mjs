import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const glyphs = {
  learning:'M5 10 18 4l13 6-13 6-13-6Zm5 3v10c4 4 12 4 16 0V13m5-3v11',
  ai:'M18 4v5m0 18v5M4 18h5m18 0h5M9 9l4 4m10 10 4 4m0-18-4 4M13 23l-4 4M18 11l2 5 5 2-5 2-2 5-2-5-5-2 5-2 2-5Z',
  new:'M8 6h20v24H8zM13 18h10m-5-5v10',
  history:'M9 11H4V6m1 5a13 13 0 1 1-1 13m14-13v8l5 3',
  profile:'M7 30v-3a8 8 0 0 1 8-8h6a8 8 0 0 1 8 8v3M18 6a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z',
  settings:'M6 9h24M6 18h24M6 27h24M13 6v6m10 3v6m-9 3v6',
  text:'M8 7h20M18 7v22m-6 0h12',
  photo:'M5 8h26v20H5Zm3 17 7-8 5 5 4-4 4 5m-8-10h.1',
  pdf:'M10 5h12l6 6v20H10Zm12 0v7h6M13 23h12m-12-5h7',
  presentation:'M5 6h26v19H5zm13 19v4m-6 2 6-2 6 2m-13-11 5-5 4 3 6-6',
  auto:'M10 5v8H4m22 18v-8h6M6 13a13 13 0 0 1 24 1M30 23a13 13 0 0 1-24-1',
  model:'m18 4 13 7v14l-13 7-13-7V11Zm0 14 13-7M18 18 5 11m13 7v14',
  speed:'M6 26a13 13 0 1 1 24 0H6Zm12-7 6-6m-6 6h.1',
  reasoning:'M18 7a10 10 0 0 0-6 18v3h12v-3a10 10 0 0 0-6-18Zm-3 25h6m-3-15v10m-4-10 4 4 4-4',
  language:'M4 8h17m-8-4v4M8 12c2 6 6 10 12 12M18 8C16 20 9 23 5 25m15 6 6-14 6 14m-10-4h8',
  support:'M6 18a12 12 0 0 1 24 0m-24 0h5v9H6zm19 0h5v9h-5zm5 9c-1 4-5 5-10 5',
  admin:'M18 4 30 9v8c0 7-5 12-12 15C11 29 6 24 6 17V9Zm-5 14 3 3 7-8',
  users:'M5 29v-3c0-5 4-8 9-8s9 3 9 8v3m5-11c4 1 5 4 5 8v3M14 6a5 5 0 1 0 0 10 5 5 0 0 0 0-10Zm11 0a5 5 0 0 1 0 10',
  stats:'M6 30h25M8 26V15m7 11V8m7 18V17m7 9V5',
  prompts:'m14 10-8 8 8 8m8-16 8 8-8 8m-2-20-4 24',
  queue:'M8 8h23M8 18h23M8 28h23M4 8h.1M4 18h.1M4 28h.1',
  connect:'m10 14 5-5a6 6 0 0 1 8 0l4 4m-1 9-5 5a6 6 0 0 1-8 0l-4-4m3 1 12-12',
  broadcast:'M5 14h7l13-7v22l-13-7H5zM10 23l3 8h4l-3-7m15-10 3-2m-3 9 3 2',
  database:'M5 10a13 5 0 1 0 26 0 13 5 0 0 0-26 0Zm0 0v16c0 7 26 7 26 0V10M5 18c0 7 26 7 26 0',
  backup:'M6 14h24v16H6zm12 10V5m-5 5 5-5 5 5',
  confirm:'M18 4a14 14 0 1 0 0 28 14 14 0 0 0 0-28Zm-6 14 4 4 8-9',
  error:'M18 4 33 30H3Zm0 9v8m0 4h.1',
  processing:'M18 5a13 13 0 1 0 13 13M18 5v5m0-5h5m-5 8v6l4 3',
  back:'M17 7 6 18l11 11M6 18h24',
  close:'m9 9 18 18m0-18L9 27',
  delete:'M6 10h24m-20 0 2 20h12l2-20M14 10V5h8v5m-7 5v10m6-10v10',
  edit:'M7 29l2-7L24 7l5 5-15 15-7 2Zm14-19 5 5',
  math:'M27 6H9l10 12L9 30h18m-4-20h4m-4 16h4',
  physics:'M6 25c-3-6 13-22 19-19 6 3-13 22-19 19Zm4-17c5-5 22 12 17 17C22 30 5 13 10 8Zm8 9h.1',
  chemistry:'M13 5h10m-8 0v10L7 29h22l-8-14V5M11 23h14',
  literature:'M5 7h10l3 3 3-3h10v22H21l-3 3-3-3H5zm13 3v22',
  subject_history:'M6 13 18 5l12 8ZM9 15v11m6-11v11m6-11v11m6-11v11M6 29h24',
  geography:'M18 4a14 14 0 1 0 0 28 14 14 0 0 0 0-28Zm0 0c-8 8-8 20 0 28 8-8 8-20 0-28ZM4 18h28',
  informatics:'M5 7h26v17H5zm13 17v5m-7 1h14M11 13l4 3-4 3m7 0h6',
  languages:'M5 7h19v13H13l-6 4v-4H5zm21 6h5v13h-2v4l-6-4h-8v-3',
};
await mkdir('assets/icons', { recursive:true });
await mkdir('config', { recursive:true });
const existing = JSON.parse(await readFile('config/icons.json','utf8').catch(() => '{}'));
const registry = {};
for (const [name,path] of Object.entries(glyphs)) {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" width="100" height="100"><path fill="none" stroke="#71839e" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" d="${path}"/></svg>\n`;
  await writeFile('assets/icons/' + name + '.svg',source);
  registry[name] = { name, svg:'assets/icons/' + name + '.svg', png:'assets/icons/' + name + '.png', id:existing[name]?.id ?? null, fallback:'◇' };
}
await writeFile('config/icons.json',JSON.stringify(registry,null,2) + '\n');

const browser = await chromium.launch({ executablePath:process.env.CHROMIUM_PATH || undefined });
try {
  const page = await browser.newPage({ viewport:{ width:100,height:100 },deviceScaleFactor:1 });
  for (const entry of Object.values(registry)) {
    await page.setContent('<style>html,body{margin:0}</style>' + await readFile(entry.svg,'utf8'));
    await page.screenshot({path:entry.png,omitBackground:true});
  }
} finally { await browser.close(); }
