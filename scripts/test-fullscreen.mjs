import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';

const origin = 'https://zegri0612.github.io/deepfocus-film-vault/';
const root = process.cwd();
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
await page.route('https://zegri0612.github.io/deepfocus-film-vault/**', async route => {
  const url = new URL(route.request().url());
  const asset = path.posix.basename(url.pathname);
  if (asset === 'media-index.json' || url.pathname.includes('/media/')) return route.continue();
  const name = url.pathname.endsWith('/deepfocus-film-vault/') ? 'index.html' : asset || 'index.html';
  if (!new Set(['index.html', 'app.js', 'catalog.js', 'style.css', 'comments.js', 'comments-config.js']).has(name)) return route.continue();
  try {
    await route.fulfill({ status: 200, contentType: name.endsWith('.html') ? 'text/html; charset=utf-8' : name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8', body: await fs.readFile(path.join(root, name), 'utf8') });
  } catch (e) { await route.abort(); throw e; }
});
try {
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => +document.querySelector('#readyCount')?.textContent > 0, null, { timeout: 20000 });
  const manifest = await (await page.request.get(origin + 'media-index.json')).json();
  const id = Object.entries(manifest).find(([, data]) => data.clips?.length > 1)?.[0];
  if (!id) throw new Error('No ready carousel film with multiple clips is available');
  const card = page.locator(`article[data-id="${id}"] .card-open`);
  await card.click();
  await page.locator('#filmDialog[open]').waitFor();
  const video = page.locator('#playerStage video');
  const wrapper = page.locator('#playerStage .native-video-wrap');
  const button = wrapper.locator('.fullscreen-button');
  await button.waitFor({ state: 'visible', timeout: 10000 });
  const order = await wrapper.evaluate(el => [...el.children].map(c => c.className));
  if (order.indexOf('fullscreen-toolbar') < 0 || order.indexOf('fullscreen-toolbar') > order.indexOf('video')) throw new Error('Fullscreen toolbar is not above the video');
  await page.waitForFunction(() => { const v = document.querySelector('#playerStage video'); return v && !v.paused && v.currentTime > .4; }, null, { timeout: 20000 });
  const buttonHeight = await button.evaluate(el => el.getBoundingClientRect().height);
  if (buttonHeight < 44) throw new Error(`Fullscreen control is too small (${buttonHeight}px)`);
  const audioBefore = await video.evaluate(v => ({ muted: v.muted, volume: v.volume }));
  const timeBefore = await video.evaluate(v => v.currentTime);
  await button.click();
  await page.waitForFunction(() => document.fullscreenElement === document.querySelector('#playerStage .native-video-wrap'), null, { timeout: 5000 });
  await page.waitForTimeout(1200);
  const during = await video.evaluate(v => ({ time: v.currentTime, muted: v.muted, volume: v.volume }));
  if (during.time <= timeBefore || during.muted !== audioBefore.muted || during.volume !== audioBefore.volume) throw new Error('Fullscreen changed playback or audio state');
  await wrapper.locator('.fullscreen-button').click();
  await page.waitForFunction(() => !document.fullscreenElement, null, { timeout: 5000 });
  if (!(await page.locator('#filmDialog').evaluate(el => el.open))) throw new Error('Fullscreen exit did not restore the film dialog');
  await wrapper.locator('.clip-controls button').last().click();
  await page.waitForFunction(() => document.querySelector('.clip-count')?.textContent?.startsWith('2 /'), null, { timeout: 10000 });
  if (await wrapper.locator('.fullscreen-button').count() !== 1) throw new Error('Carousel change removed fullscreen control');
  if (errors.length) throw new Error('Page errors: ' + errors.join('; '));
  console.log(JSON.stringify({ ok: true, id, order, audio: during, verified: ['trusted click enters wrapper fullscreen', 'playback and sound continue', 'exit restores dialog', 'carousel retains control'] }));
} finally { await browser.close(); }
