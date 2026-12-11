import { COMMENTS_ENDPOINT } from './comments-config.js?v=20261211';

const PEOPLE = ['tomi', 'adriam', 'zoli'];
const MAX_LENGTH = 8000;
const DRAFT_KEY = 'deepfocus-shared-comments-drafts-v1';
const slots = new Map();
const fields = new Map();
let generation = 0;
let activeFilm = null;
let pollTimer = null;
let loadController = null;
let writerToken = '';
let writerTokenExpiry = 0;
let writerTokenPromise = null;

function readDrafts() {
  try {
    const value = JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch { return {}; }
}
function saveDraft(film, person, text) {
  const drafts = readDrafts(), key = `${film}/${person}`;
  drafts[key] = String(text);
  try { localStorage.setItem(DRAFT_KEY, JSON.stringify(drafts)); } catch {}
}
function clearDraft(film, person) {
  const drafts = readDrafts(); delete drafts[`${film}/${person}`];
  try { localStorage.setItem(DRAFT_KEY, JSON.stringify(drafts)); } catch {}
}
function fieldEls(person) {
  const input = document.querySelector(`#comment-${person}`);
  const status = document.querySelector(`#comment-status-${person}`);
  let controls = input.parentElement.querySelector('.comment-conflict-controls');
  if (!controls) {
    controls = document.createElement('div');
    controls.className = 'comment-conflict-controls';
    controls.hidden = true;
    const useServer = document.createElement('button');
    useServer.type = 'button'; useServer.className = 'secondary-button'; useServer.textContent = 'Szerververzió betöltése';
    const retryOwn = document.createElement('button');
    retryOwn.type = 'button'; retryOwn.className = 'secondary-button'; retryOwn.textContent = 'Saját szöveg újrapróbálása';
    controls.append(useServer, retryOwn); input.parentElement.append(controls);
  }
  return { input, status, controls, useServer: controls.children[0], retryOwn: controls.children[1] };
}
function slotFor(film, person) {
  const key = `${film}/${person}`;
  if (!slots.has(key)) slots.set(key, { key, film, person, revision: 0, saved: '', draft: '', timer: null, writing: false, conflict: null, failed: false, loaded: false, els: fieldEls(person) });
  return slots.get(key);
}
function visible(s, gen) { return generation === gen && activeFilm === s.film && fields.get(s.person) === s; }
function say(s, message, gen) { if (visible(s, gen)) s.els.status.textContent = message; }
function apiUrl(path) { return `${COMMENTS_ENDPOINT.replace(/\/$/, '')}${path}`; }
function expiryTime(value) {
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}
async function getWriterToken(force = false) {
  if (!force && writerToken && Date.now() < writerTokenExpiry - 15000) return writerToken;
  if (writerTokenPromise) return writerTokenPromise;
  writerTokenPromise = (async () => {
    const response = await fetch(apiUrl('/api/session'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    let data = {};
    try { data = await response.json(); } catch {}
    if (!response.ok || typeof data.token !== 'string' || !data.token) throw new Error(data.error || `HTTP ${response.status}`);
    writerToken = data.token; writerTokenExpiry = expiryTime(data.expiresAt);
    if (!writerTokenExpiry) writerTokenExpiry = Date.now() + 60000;
    return writerToken;
  })();
  try { return await writerTokenPromise; } finally { writerTokenPromise = null; }
}
async function sendRequest(path, options, token) {
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(apiUrl(path), { ...options, headers });
}
async function request(path, options = {}) {
  const isWrite = options.method === 'PUT';
  let token = isWrite ? await getWriterToken() : '';
  let response = await sendRequest(path, options, token);
  if (isWrite && response.status === 401) {
    if (writerToken === token) { writerToken = ''; writerTokenExpiry = 0; }
    token = await getWriterToken();
    response = await sendRequest(path, options, token);
  }
  let data = {};
  try { data = await response.json(); } catch {}
  if (!response.ok) { const error = new Error(data.error || `HTTP ${response.status}`); error.status = response.status; error.data = data; throw error; }
  return data;
}
function display(s, value, gen) {
  if (!visible(s, gen)) return;
  s.els.input.value = value;
}
function schedule(s, gen, delay = 600) {
  clearTimeout(s.timer);
  s.timer = setTimeout(() => { s.timer = null; void drain(s, gen); }, delay);
}
async function drain(s, gen) {
  if (!s.loaded || s.writing || s.conflict || s.failed || s.draft === s.saved) return;
  s.writing = true;
  const sending = s.draft;
  let succeeded = false;
  say(s, 'Mentés folyamatban…', gen);
  try {
    const result = await request(`/api/comments/${encodeURIComponent(s.film)}/${s.person}`, {
      method: 'PUT', body: JSON.stringify({ text: sending, revision: s.revision })
    });
    s.revision = Number(result.revision) || 0; s.saved = String(result.text ?? sending); s.failed = false; succeeded = true;
    if (s.draft === sending) { s.draft = s.saved; clearDraft(s.film, s.person); }
    if (visible(s, gen)) { s.els.controls.hidden = true; say(s, 'Mentve', gen); }
  } catch (error) {
    if (error.status === 409 && error.data?.current) {
      s.conflict = error.data.current;
      s.failed = false;
      s.revision = Number(s.conflict.revision) || s.revision;
      if (visible(s, gen)) { s.els.controls.hidden = false; say(s, 'Ütközés: valaki közben módosította. Válassz verziót.', gen); }
    } else {
      s.failed = true;
      saveDraft(s.film, s.person, s.draft);
      say(s, 'Mentési hiba. A piszkozat ezen az eszközön megmaradt.', gen);
      if (visible(s, gen)) { s.els.controls.hidden = false; s.els.useServer.hidden = true; s.els.retryOwn.hidden = false; }
    }
  } finally {
    s.writing = false;
    if (succeeded && s.draft !== s.saved && !s.conflict) {
      if (visible(s, gen)) schedule(s, gen, 0); else void drain(s, gen);
    }
  }
}
async function refresh(film, gen, initial = false) {
  if (!COMMENTS_ENDPOINT) {
    for (const person of PEOPLE) { const s = fields.get(person); if (s) { s.els.input.disabled = true; say(s, 'A közös hozzászólások szolgáltatása még nincs beállítva.', gen); } }
    return;
  }
  const controller = new AbortController();
  if (initial) { loadController?.abort(); loadController = controller; }
  try {
    const data = await request(`/api/comments?film=${encodeURIComponent(film)}`, { signal: controller.signal });
    if (generation !== gen || activeFilm !== film) return;
    for (const person of PEOPLE) {
      const s = fields.get(person); if (!s || s.film !== film) continue;
      const item = data.comments?.[person] || { text: '', revision: 0 };
      if (!s.loaded) {
        s.revision = Number(item.revision) || 0; s.saved = String(item.text || ''); s.loaded = true;
        const drafts = readDrafts(), key = `${film}/${person}`;
        if (Object.prototype.hasOwnProperty.call(drafts, key)) {
          s.draft = String(drafts[key]).slice(0, MAX_LENGTH); display(s, s.draft, gen); saveDraft(film, person, s.draft);
          s.els.input.disabled = false;
          if (s.draft !== s.saved) schedule(s, gen);
        } else { s.draft = s.saved; display(s, s.saved, gen); s.els.input.disabled = false; }
        say(s, '', gen);
      } else if (s.draft === s.saved && !s.writing) {
        s.revision = Number(item.revision) || 0; s.saved = String(item.text || ''); s.draft = s.saved; display(s, s.saved, gen);
        say(s, '', gen);
      }
    }
  } catch (error) {
    if (error.name === 'AbortError' || generation !== gen || activeFilm !== film) return;
    if (!initial) return;
    for (const person of PEOPLE) { const s = fields.get(person); if (!s) continue; if (!s.loaded) s.els.input.disabled = true; say(s, 'Betöltés sikertelen.', gen); }
    const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'secondary-button comment-load-retry'; retry.textContent = 'Újrapróbálás';
    const first = fields.get(PEOPLE[0]);
    if (first && !first.els.controls.parentElement.querySelector('.comment-load-retry')) {
      retry.addEventListener('click', () => { retry.remove(); for (const p of PEOPLE) { const s = fields.get(p); if (s) say(s, 'Betöltés…', gen); } void refresh(film, gen, true); });
      first.els.controls.after(retry);
    }
  }
}
function install(person) {
  const els = fieldEls(person); if (els.input.dataset.commentsBound) return;
  els.input.dataset.commentsBound = '1'; els.input.maxLength = MAX_LENGTH;
  els.input.addEventListener('input', () => {
    const s = fields.get(person); if (!s || s.film !== activeFilm || !s.loaded) return;
    s.draft = els.input.value.slice(0, MAX_LENGTH); s.failed = false; saveDraft(s.film, person, s.draft);
    els.controls.hidden = !s.conflict; els.useServer.hidden = !s.conflict; els.retryOwn.hidden = false;
    schedule(s, generation);
  });
  els.useServer.addEventListener('click', () => {
    const s = fields.get(person); if (!s?.conflict) return;
    s.saved = String(s.conflict.text || ''); s.draft = s.saved; s.revision = Number(s.conflict.revision) || 0; s.conflict = null; s.failed = false;
    clearDraft(s.film, person); display(s, s.saved, generation); els.controls.hidden = true; say(s, 'Szerververzió betöltve.', generation);
  });
  els.retryOwn.addEventListener('click', () => {
    const s = fields.get(person); if (!s) return;
    if (s.conflict) { s.saved = String(s.conflict.text || ''); s.revision = Number(s.conflict.revision) || 0; s.conflict = null; }
    s.failed = false;
    els.controls.hidden = true; schedule(s, generation, 0);
  });
  fields.set(person, null);
}

for (const person of PEOPLE) install(person);
export function openComments(film, legacyText = '') {
  generation++; activeFilm = String(film); loadController?.abort(); clearInterval(pollTimer); fields.clear();
  const gen = generation;
  const legacy = document.querySelector('#legacyComment'), legacyTextEl = document.querySelector('#legacyCommentText');
  legacyTextEl.textContent = legacyText || ''; legacy.hidden = !legacyText;
  for (const person of PEOPLE) {
    const s = slotFor(activeFilm, person); fields.set(person, s);
    s.els.input.disabled = !s.loaded;
    s.els.input.value = s.loaded ? s.draft : '';
    s.els.controls.hidden = !(s.conflict || s.failed);
    s.els.useServer.hidden = !s.conflict;
    s.els.retryOwn.hidden = !(s.conflict || s.failed);
    say(s, s.conflict ? 'Ütközés: valaki közben módosította. Válassz verziót.' : s.failed ? 'Mentési hiba. A piszkozat ezen az eszközön megmaradt.' : COMMENTS_ENDPOINT ? 'Betöltés…' : 'A közös hozzászólások szolgáltatása még nincs beállítva.', gen);
  }
  void refresh(activeFilm, gen, true);
  if (COMMENTS_ENDPOINT) pollTimer = setInterval(() => { if (!document.hidden) void refresh(activeFilm, generation); }, 10000);
}
export function closeComments() {
  const oldGen = generation; clearInterval(pollTimer); pollTimer = null; loadController?.abort(); loadController = null;
  for (const s of fields.values()) { clearTimeout(s.timer); s.timer = null; if (s.loaded && !s.failed && s.draft !== s.saved) void drain(s, oldGen); }
  generation++; activeFilm = null; fields.clear();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && activeFilm && COMMENTS_ENDPOINT) void refresh(activeFilm, generation); });
window.addEventListener('focus', () => { if (activeFilm && COMMENTS_ENDPOINT) void refresh(activeFilm, generation); });
