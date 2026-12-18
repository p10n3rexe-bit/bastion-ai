import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createWebServer } from '../dist/server.js';
import { readWebConfig } from '../dist/config.js';

const server = createWebServer(readWebConfig({TELEGRAM_BOT_USERNAME:'Bastion_browser_test_bot'}));
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
const output = process.env.BASTION_CAPTURE_DIR;
if (output) await mkdir(output,{recursive:true});
try {
  for (const [width,height] of [[1440,1000],[768,1024],[390,844],[320,760]]) {
    const page = await browser.newPage({viewport:{width,height},reducedMotion:'reduce'});
    try {
      const bad = [];
      page.on('pageerror',error=>bad.push(error.message));
      page.on('response',response=>{if (response.status() >= 400) bad.push(response.status() + ' ' + response.url());});
      await page.goto(base,{waitUntil:'networkidle'});
      await page.locator('.hero-image').evaluate(img=>img.decode());
      assert.equal(await page.locator('html').getAttribute('lang'),'ru');
      for (const path of ['/', '/features', '/privacy', '/status']) {
        await page.goto(base + path,{waitUntil:'networkidle'});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),width + ': horizontal overflow ' + path);
        assert.equal(await page.locator('h1').count(),1);
      }
      await page.goto(base,{waitUntil:'networkidle'});
      if (output && [1440,390].includes(width)) await page.screenshot({path:output + '/bastion-web-' + width + '.png',fullPage:true});
      await page.keyboard.press('Tab');
      assert.equal(await page.locator(':focus').getAttribute('href'),'#main');
      if (width <= 900) {
        const menu = page.locator('.mobile-menu summary');
        await menu.focus();
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('.mobile-menu').getAttribute('open'),'');
        const mobileLink = page.locator('.mobile-menu a[href="/features"]');
        assert.equal(await mobileLink.isVisible(),true);
        await mobileLink.click();
        await page.waitForURL('**/features');
      }
      await page.goto(base,{waitUntil:'networkidle'});
      await page.getByRole('link',{name:'EN',exact:true}).click();
      assert.equal(await page.locator('html').getAttribute('lang'),'en');
      assert.equal(await page.getByRole('link',{name:'Open in Telegram'}).getAttribute('href'),'https://t.me/Bastion_browser_test_bot');
      await page.locator('.faq-list summary').first().focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('.faq-list details').first().getAttribute('open'),'');
      assert.deepEqual(bad,[]);
      console.log(width + '×' + height + ': layout, keyboard, locale, Telegram and FAQ OK');
    } finally { await page.close(); }
  }
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
