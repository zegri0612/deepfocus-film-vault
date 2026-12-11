import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';

const origin = 'https://zegri0612.github.io/deepfocus-film-vault/';
const root = process.cwd();
const probeFilm = 'PROBE000001';
const marker = `shared-comments-ci-${Date.now()}`;
const config = await fs.readFile(path.join(root, 'comments-config.js'), 'utf8');
const endpointMatch = config.match(/COMMENTS_ENDPOINT\s*=\s*['"]([^'"]+)['"]/);
const endpoint = endpointMatch?.[1]?.replace(/\/$/, '');
if (!endpoint || !/^https:\/\//.test(endpoint)) throw new Error('comments-config.js must contain the deployed HTTPS comments endpoint');

const catalog = await fs.readFile(path.join(root, 'catalog.js'), 'utf8');
const firstId = catalog.match(/\['([^']+)'/)?.[1];
if (!firstId || firstId === probeFilm) throw new Error('Could not reserve the test film ID from the first catalog entry');
const probeCatalog = catalog.replace(`['${firstId}'`, `['${probeFilm}'`);
if (probeCatalog === catalog) throw new Error('Test catalog fixture did not replace its first real ID');

const api = async (film) => {
  const response = await fetch(`${endpoint}/api/comments?film=${encodeURIComponent(film)}`);
  if (!response.ok) throw new Error(`Comments service GET failed (${response.status})`);
  return response.json();
};
const newToken = async () => {
  const response = await fetch(`${endpoint}/api/session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.token) throw new Error(`Comments session unavailable (${response.status})`);
  return data.token;
};
const put = async (film, person, text, revision, token) => {
  const response = await fetch(`${endpoint}/api/comments/${encodeURIComponent(film)}/${person}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ text, revision })
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
};
async function clearProbe(token) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const data = await api(probeFilm);
    let conflicted = false;
    for (const person of ['tomi', 'adriam', 'zoli']) {
      const current = data.comments?.[person] || { text: '', revision: 0 };
      if (!current.text) continue;
      const result = await put(probeFilm, person, '', Number(current.revision) || 0, token);
      if (result.status === 409) conflicted = true;
      else if (result.status !== 200) throw new Error(`Could not clear probe ${person} record (${result.status})`);
    }
    if (!conflicted) return;
  }
  throw new Error('Could not clear probe records after revision conflicts');
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const contexts = [await browser.newContext(), await browser.newContext()];
const pages = await Promise.all(contexts.map(context => context.newPage()));
const cleanups = [];
const observedErrors = [];

async function routeCandidate(page) {
  await page.route('https://zegri0612.github.io/deepfocus-film-vault/**', async route => {
    const url = new URL(route.request().url());
    const asset = path.posix.basename(url.pathname);
    if (asset === 'media-index.json') return route.continue();
    const localName = url.pathname.endsWith('/deepfocus-film-vault/') ? 'index.html' : asset || 'index.html';
    const known = new Set(['index.html', 'app.js', 'catalog.js', 'style.css', 'comments.js', 'comments-config.js']);
    if (!known.has(localName)) return route.continue();
    try {
      let body = localName === 'catalog.js' ? probeCatalog : await fs.readFile(path.join(root, localName), 'utf8');
      const contentType = localName.endsWith('.html') ? 'text/html; charset=utf-8' : localName.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
      await route.fulfill({ status: 200, contentType, body });
    } catch (error) { await route.abort(); throw error; }
  });
  page.on('pageerror', error => observedErrors.push(String(error).slice(0, 250)));
}

async function openProbe(page, contextIndex) {
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.locator(`article[data-id="${probeFilm}"] .card-open`).waitFor({ state: 'visible', timeout: 15000 });
  if (contextIndex === 0) {
    await page.evaluate(({ film, note }) => {
      const old = { custom: [], favorites: [], notes: { [film]: note } };
      localStorage.setItem('deepfocus-vault-v1', JSON.stringify(old));
    }, { film: probeFilm, note: `${marker}-legacy-local-note` });
    await page.reload({ waitUntil: 'domcontentloaded' });
  }
  await page.locator(`article[data-id="${probeFilm}"] .card-open`).click();
  await page.locator('#filmDialog[open]').waitFor({ timeout: 10000 });
  await page.locator('#comment-tomi:not([disabled])').waitFor({ timeout: 20000 });
  return page;
}

try {
  const token = await newToken();
  await clearProbe(token);
  for (const page of pages) await routeCandidate(page);
  for (let i = 0; i < pages.length; i++) await openProbe(pages[i], i);

  const first = pages[0], second = pages[1];
  if (await first.locator('#filmCommentsTitle').textContent() !== 'Mi tetszett benne?') throw new Error('Shared comments heading mismatch');
  for (const [person, label] of [['tomi', 'Tomi'], ['adriam', 'Adriám'], ['zoli', 'Zoli']]) {
    if (await first.locator(`label[for="comment-${person}"]`).textContent() !== label) throw new Error(`Missing exact comment label: ${label}`);
  }
  if (await first.locator('[data-view="favorites"]').count() !== 0) throw new Error('Favorites navigation item should be absent');
  const legacy = `${marker}-legacy-local-note`;
  if (await first.locator('#legacyCommentText').textContent() !== legacy) throw new Error('Legacy local note was not shown as local-only text');
  for (const page of pages) {
    for (const person of ['tomi', 'adriam', 'zoli']) {
      if (await page.locator(`#comment-${person}`).inputValue() !== '') throw new Error(`Probe ${person} field should start empty`);
    }
  }
  const storedAfterOpen = await api(probeFilm);
  if (Object.values(storedAfterOpen.comments || {}).some(value => value.text === legacy)) throw new Error('Legacy local note was uploaded to the shared service');

  const tomiText = `${marker}-tomi`;
  await first.locator('#comment-tomi').fill(tomiText);
  await first.waitForFunction(() => document.querySelector('#comment-status-tomi')?.textContent === 'Mentve', null, { timeout: 15000 });
  await first.locator('#closeFilmButton').click();
  await first.locator('#filmDialog').waitFor({ state: 'hidden' });
  await first.locator(`article[data-id="${probeFilm}"] .card-open`).click();
  await first.locator('#comment-tomi:not([disabled])').waitFor({ timeout: 10000 });
  if (await first.locator('#comment-tomi').inputValue() !== tomiText) throw new Error('Saved field did not restore enabled with its value after close/reopen');
  await second.waitForFunction(value => document.querySelector('#comment-tomi')?.value === value, tomiText, { timeout: 15000 });

  const zoliText = `${marker}-zoli`;
  await first.locator('#comment-zoli').fill(zoliText);
  await first.waitForFunction(() => document.querySelector('#comment-status-zoli')?.textContent === 'Mentve', null, { timeout: 15000 });
  await second.waitForFunction(value => document.querySelector('#comment-zoli')?.value === value, zoliText, { timeout: 15000 });
  if (await second.locator('#comment-tomi').inputValue() !== tomiText) throw new Error('Independent Tomi field changed when Zoli was saved');

  const blockedZoli = `**/api/comments/${probeFilm}/zoli`;
  await first.route(blockedZoli, route => route.request().method() === 'PUT' ? route.abort() : route.continue());
  await first.locator('#comment-zoli').fill('');
  await first.waitForFunction(() => /hiba/i.test(document.querySelector('#comment-status-zoli')?.textContent || ''), null, { timeout: 15000 });
  if (await first.locator('#comment-zoli').inputValue() !== '') throw new Error('Offline clear draft was not retained before reload');
  await first.reload({ waitUntil: 'domcontentloaded' });
  await first.locator(`article[data-id="${probeFilm}"] .card-open`).click();
  await first.locator('#comment-zoli:not([disabled])').waitFor({ timeout: 20000 });
  await first.waitForFunction(() => /hiba/i.test(document.querySelector('#comment-status-zoli')?.textContent || ''), null, { timeout: 15000 });
  if (await first.locator('#comment-zoli').inputValue() !== '') throw new Error('Empty unsaved clear draft was lost on reload');
  const retryClear = first.locator('#comment-zoli').locator('..').locator('.comment-conflict-controls button').nth(1);
  if (!await retryClear.isVisible()) throw new Error('Reloaded offline clear draft has no visible retry control');
  await first.unroute(blockedZoli);
  await retryClear.click();
  await first.waitForFunction(() => document.querySelector('#comment-status-zoli')?.textContent === 'Mentve', null, { timeout: 15000 });
  if ((await api(probeFilm)).comments?.zoli?.text !== '') throw new Error('Explicit retry did not persist the cleared field');

  // Hold the second context's debounce so the competing real API write has a deterministic stale revision.
  await second.evaluate(() => {
    const nativeTimeout = window.setTimeout.bind(window);
    const pending = [];
    window.__commentsNativeTimeout = nativeTimeout;
    window.setTimeout = (fn, delay, ...args) => {
      if (delay === 600) { pending.push(() => fn(...args)); return 987654321; }
      return nativeTimeout(fn, delay, ...args);
    };
    window.__releaseCommentDebounce = () => { window.setTimeout = nativeTimeout; for (const run of pending) run(); pending.length = 0; };
  });
  const staleState = await api(probeFilm), staleRevision = Number(staleState.comments?.adriam?.revision) || 0;
  const losingDraft = `${marker}-adriam-own-draft`, winningText = `${marker}-adriam-other-context`;
  await second.locator('#comment-adriam').fill(losingDraft);
  const winner = await put(probeFilm, 'adriam', winningText, staleRevision, token);
  if (winner.status !== 200) throw new Error(`Competing actor write failed (${winner.status})`);
  await second.evaluate(() => window.__releaseCommentDebounce());
  await second.waitForFunction(() => /ütközés/i.test(document.querySelector('#comment-status-adriam')?.textContent || ''), null, { timeout: 15000 });
  if (await second.locator('#comment-adriam').inputValue() !== losingDraft) throw new Error('409 handling did not preserve the local draft');
  if (await second.locator('#comment-status-adriam').locator('..').locator('.comment-conflict-controls button').count() !== 2) throw new Error('409 conflict choices were not shown');
  let latest = await api(probeFilm);
  if (latest.comments?.adriam?.text !== winningText) throw new Error('Stale write overwrote the other context after 409');
  await second.locator('#comment-adriam').locator('..').locator('.comment-conflict-controls button').nth(1).click();
  await second.waitForFunction(() => document.querySelector('#comment-status-adriam')?.textContent === 'Mentve', null, { timeout: 15000 });
  latest = await api(probeFilm);
  if (latest.comments?.adriam?.text !== losingDraft) throw new Error('Explicit retry did not save the preserved draft against the latest revision');

  if (observedErrors.length) throw new Error(`Candidate page errors: ${observedErrors.join('; ')}`);
  console.log(JSON.stringify({ ok: true, probeFilm, contexts: 2, verified: ['three labels and heading', 'favorites nav absent', 'legacy text stays local', 'close/reopen restores saved field', 'offline empty draft survives reload with retry', 'independent shared saves/read', '409 keeps winner until explicit retry'] }));
} finally {
  try { const token = await newToken(); await clearProbe(token); } finally {
    await Promise.all(contexts.map(context => context.close()));
    await browser.close();
  }
}
