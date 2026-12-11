import { films } from './film-ids.js';

const PEOPLE = new Set(['tomi', 'adriam', 'zoli']);
const ALLOWED_ORIGIN = 'https://zegri0612.github.io';
const MAX_TEXT = 8000;
const MAX_BODY = 24 * 1024;
const EMPTY = () => ({ text: '', revision: 0, updatedAt: null });

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    if (origin && origin !== ALLOWED_ORIGIN) return new Response('Forbidden origin', { status: 403 });
    if (request.method === 'OPTIONS') {
      if (origin !== ALLOWED_ORIGIN) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: cors(origin, 'GET, POST, PUT, OPTIONS') });
    }
    const headers = cors(origin, 'GET, POST, PUT, OPTIONS');
    try {
      if (!env?.DB) return json({ error: 'Database unavailable' }, 503, headers);
      const url = new URL(request.url);
      if (request.method === 'GET' && url.pathname === '/health') {
        if (typeof env.COMMENTS_SIGNING_KEY !== 'string' || env.COMMENTS_SIGNING_KEY.length < 32) return json({ status: 'signing_key_missing' }, 503, headers);
        const row = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='comments'").first();
        if (!row) return json({ status: 'schema_missing' }, 503, headers);
        const columns = await env.DB.prepare('PRAGMA table_info(comments)').all();
        const names = new Set((columns.results || []).map(x => x.name));
        if (!['film_id', 'person', 'text', 'revision', 'updated_at'].every(x => names.has(x))) return json({ status: 'schema_invalid' }, 503, headers);
        return json({ status: 'ok' }, 200, headers);
      }
      if (request.method === 'POST' && url.pathname === '/api/session') {
        if (typeof env.COMMENTS_SIGNING_KEY !== 'string' || env.COMMENTS_SIGNING_KEY.length < 32) return json({ error: 'Authorization unavailable' }, 503, headers);
        return json(await mintSession(env.COMMENTS_SIGNING_KEY), 200, headers);
      }
      if (request.method === 'GET' && url.pathname === '/api/comments') {
        const film = url.searchParams.get('film');
        if (!validFilm(film)) return json({ error: 'Unknown film' }, 404, headers);
        const rows = await env.DB.prepare('SELECT person,text,revision,updated_at FROM comments WHERE film_id=?').bind(film).all();
        const comments = { tomi: EMPTY(), adriam: EMPTY(), zoli: EMPTY() };
        for (const row of rows.results || []) if (PEOPLE.has(row.person)) comments[row.person] = shape(row);
        return json({ film, comments }, 200, headers);
      }
      const match = request.method === 'PUT' && url.pathname.match(/^\/api\/comments\/([^/]+)\/([^/]+)$/);
      if (match) {
        const claims = await verifySession(request.headers.get('Authorization'), env.COMMENTS_SIGNING_KEY);
        if (!claims) return json({ error: 'Authorization required' }, 401, headers);
        const film = decodeURIComponent(match[1]);
        const person = decodeURIComponent(match[2]);
        if (!validFilm(film)) return json({ error: 'Unknown film' }, 404, headers);
        if (!PEOPLE.has(person)) return json({ error: 'Unknown person' }, 404, headers);
        const declared = Number(request.headers.get('Content-Length') || 0);
        if (declared > MAX_BODY) return json({ error: 'Payload too large' }, 413, headers);
        const raw = await request.text();
        if (new TextEncoder().encode(raw).byteLength > MAX_BODY) return json({ error: 'Payload too large' }, 413, headers);
        let input;
        try { input = JSON.parse(raw); } catch { return json({ error: 'Invalid JSON' }, 400, headers); }
        if (!input || typeof input.text !== 'string' || input.text.length > MAX_TEXT || !Number.isSafeInteger(input.revision) || input.revision < 0) return json({ error: 'Invalid comment or revision' }, 400, headers);
        const now = new Date().toISOString();
        let result;
        if (input.revision === 0) {
          result = await env.DB.prepare('INSERT OR IGNORE INTO comments(film_id,person,text,revision,updated_at) VALUES(?,?,?,1,?)').bind(film, person, input.text, now).run();
        } else {
          result = await env.DB.prepare('UPDATE comments SET text=?,revision=revision+1,updated_at=? WHERE film_id=? AND person=? AND revision=?').bind(input.text, now, film, person, input.revision).run();
        }
        if (result.meta?.changes === 1) return json({ text: input.text, revision: input.revision + 1, updatedAt: now }, 200, headers);
        const current = await env.DB.prepare('SELECT text,revision,updated_at FROM comments WHERE film_id=? AND person=?').bind(film, person).first();
        return json({ error: 'Revision conflict', current: current ? shape(current) : EMPTY() }, 409, headers);
      }
      return json({ error: 'Not found' }, 404, headers);
    } catch {
      return json({ error: 'Internal error' }, 500, headers);
    }
  }
};

function validFilm(id) { return typeof id === 'string' && (id === 'PROBE000001' || films.has(id)); }
function shape(row) { return { text: row.text, revision: row.revision, updatedAt: row.updated_at }; }
function cors(origin, methods) {
  const h = new Headers({ 'Cache-Control': 'no-store', 'Vary': 'Origin' });
  if (origin === ALLOWED_ORIGIN) {
    h.set('Access-Control-Allow-Origin', origin);
    h.set('Access-Control-Allow-Methods', methods);
    h.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    h.set('Access-Control-Max-Age', '600');
  }
  return h;
}
function json(value, status, headers) { const h = new Headers(headers); h.set('Content-Type', 'application/json; charset=utf-8'); return new Response(JSON.stringify(value), { status, headers: h }); }

const enc = new TextEncoder();
function b64url(bytes) { return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); }
function decode64url(value) { const s=value.replace(/-/g,'+').replace(/_/g,'/'); return Uint8Array.from(atob(s+'='.repeat((4-s.length%4)%4)),c=>c.charCodeAt(0)); }
async function signingKey(secret) { return crypto.subtle.importKey('raw', enc.encode(secret), {name:'HMAC',hash:'SHA-256'}, false, ['sign','verify']); }
async function mintSession(secret) {
  const now=Math.floor(Date.now()/1000), expiresAt=now+1800;
  const header=b64url(enc.encode(JSON.stringify({alg:'HS256',typ:'JWT'})));
  const payload=b64url(enc.encode(JSON.stringify({collection:'deepfocus-vault',scope:'comments:write',iat:now,exp:expiresAt,jti:b64url(crypto.getRandomValues(new Uint8Array(18)))})));
  const input=`${header}.${payload}`;
  const signature=await crypto.subtle.sign('HMAC',await signingKey(secret),enc.encode(input));
  return {token:`${input}.${b64url(signature)}`,expiresAt:new Date(expiresAt*1000).toISOString()};
}
async function verifySession(auth, secret) {
  if(typeof secret!=='string' || secret.length<32 || !auth?.startsWith('Bearer ')) return null;
  const parts=auth.slice(7).split('.'); if(parts.length!==3) return null;
  try {
    const key=await signingKey(secret), input=`${parts[0]}.${parts[1]}`;
    if(!await crypto.subtle.verify('HMAC',key,decode64url(parts[2]),enc.encode(input))) return null;
    const header=JSON.parse(new TextDecoder().decode(decode64url(parts[0]))), claims=JSON.parse(new TextDecoder().decode(decode64url(parts[1])));
    const now=Math.floor(Date.now()/1000);
    if(header.alg!=='HS256' || header.typ!=='JWT' || claims.collection!=='deepfocus-vault' || claims.scope!=='comments:write' || !Number.isInteger(claims.exp) || claims.exp<=now || claims.exp>now+1800 || !Number.isInteger(claims.iat) || claims.iat>now+30 || typeof claims.jti!=='string') return null;
    return claims;
  } catch { return null; }
}
