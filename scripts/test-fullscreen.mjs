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
async function verifyFilm(id, carousel) {
  await page.locator(`article[data-id="${id}"] .card-open`).click();
  await page.locator('#filmDialog[open]').waitFor();
  const wrapper = page.locator('#playerStage .native-video-wrap');
  const video = wrapper.locator('video');
  const button = wrapper.locator('.fullscreen-button');
  await button.waitFor({ state: 'visible', timeout: 10000 });
  const positions = await wrapper.evaluate(el => {
    const toolbar = el.querySelector('.fullscreen-toolbar').getBoundingClientRect();
    const video = el.querySelector('video').getBoundingClientRect();
    return { toolbarBottom: toolbar.bottom, videoTop: video.top };
  });
  if (positions.toolbarBottom > positions.videoTop) throw new Error('Fullscreen toolbar is not above the video');
  await page.waitForFunction(() => { const v = document.querySelector('#playerStage video'); return v && !v.paused && v.currentTime > .4; }, null, { timeout: 20000 });
  if (await wrapper.evaluate(el => typeof el.requestFullscreen !== 'function')) throw new Error('Fullscreen API is unsupported; fullscreen cannot be verified');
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
  if (carousel) {
    await wrapper.locator('.clip-controls button').last().click();
    await page.waitForFunction(() => document.querySelector('.clip-count')?.textContent?.startsWith('2 /'), null, { timeout: 10000 });
    if (await wrapper.locator('.fullscreen-button').count() !== 1) throw new Error('Carousel change removed fullscreen control');
  }
  await page.locator('#closeFilmButton').click();
  await page.locator('#filmDialog').waitFor({ state: 'hidden' });
  return { id, positions, during };
}
try {
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => +document.querySelector('#readyCount')?.textContent > 0, null, { timeout: 20000 });
  const manifest = await (await page.request.get(origin + 'media-index.json')).json();
  const carouselId = Object.entries(manifest).find(([, data]) => data.clips?.length > 1)?.[0];
  const ordinaryId = Object.entries(manifest).find(([, data]) => data.video && (data.clips?.length || 0) <= 1)?.[0];
  if (!ordinaryId) throw new Error('No ready ordinary native film is available');
  if (!carouselId) throw new Error('No ready carousel film with multiple clips is available');
  const ordinary = await verifyFilm(ordinaryId, false);
  const carousel = await verifyFilm(carouselId, true);
  if (errors.length) throw new Error('Page errors: ' + errors.join('; '));
  console.log(JSON.stringify({ ok: true, ordinary, carousel, verified: ['trusted click enters wrapper fullscreen', 'toolbar sits above video', 'playback and sound continue', 'exit restores dialog', 'carousel retains control'] }));
} finally { await browser.close(); }
