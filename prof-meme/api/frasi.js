// Shared phrases + photos, stored in Vercel Blob so everyone sees the same list.
import { put, list, del } from '@vercel/blob';
import { randomUUID, timingSafeEqual } from 'node:crypto';

const PREFIX = 'frasi/';
const MAX_TEXT = 140;
const MAX_PHOTO_BYTES = 2_500_000;
const MAX_PHRASES = 500;
const SEED = { id: 'seed-non-la-sento', text: 'Non la sento', count: 99, photo: 'foto/maglione-rosso.webp', created: 0 };

const json = (res, code, body) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(body)); };
const clean = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
const isId = (s) => typeof s === 'string' && /^[a-z0-9-]{4,60}$/.test(s);

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 4_000_000) throw new Error('too big'); chunks.push(c); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

async function loadAll() {
  const out = []; let cursor;
  do {
    const r = await list({ prefix: PREFIX, cursor, limit: 1000 });
    out.push(...r.blobs); cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  const items = await Promise.all(out.map(async (b) => {
    try { const r = await fetch(`${b.url}?v=${Date.parse(b.uploadedAt) || Date.now()}`, { cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; }
  }));
  const phrases = items.filter(Boolean);
  if (!phrases.some(p => p.id === SEED.id)) { await save(SEED); phrases.push(SEED); }
  return phrases;
}
const save = (p) => put(`${PREFIX}${p.id}.json`, JSON.stringify(p), { access: 'public', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json', cacheControlMaxAge: 60 });

function decodePhoto(dataUrl) {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length === 0 || buf.length > MAX_PHOTO_BYTES) return null;
  const magic = { jpeg: [0xff, 0xd8, 0xff], png: [0x89, 0x50, 0x4e, 0x47], webp: [0x52, 0x49, 0x46, 0x46] }[m[1]];
  if (!magic.every((b, i) => buf[i] === b)) return null;
  return { buf, ext: m[1] === 'jpeg' ? 'jpg' : m[1], type: `image/${m[1]}` };
}

function isAdmin(key) {
  const real = process.env.ADMIN_KEY || '';
  if (!real || typeof key !== 'string' || key.length !== real.length) return false;
  return timingSafeEqual(Buffer.from(key), Buffer.from(real));
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const phrases = await loadAll();
      phrases.sort((a, b) => b.count - a.count || b.created - a.created);
      return json(res, 200, { phrases });
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'method' });

    const body = await readBody(req);
    const action = body.action;

    if (action === 'add') {
      const text = clean(body.text);
      if (text.length < 2) return json(res, 400, { error: 'La frase è troppo corta' });
      let photo = null;
      if (body.photo) {
        const img = decodePhoto(body.photo);
        if (!img) return json(res, 400, { error: 'Foto non valida o troppo grande' });
        const up = await put(`foto-classe/${randomUUID()}.${img.ext}`, img.buf, { access: 'public', contentType: img.type, addRandomSuffix: false });
        photo = up.url;
      }
      const all = await loadAll();
      const ex = all.find(p => p.text.toLowerCase() === text.toLowerCase());
      if (ex) { ex.count++; if (photo) ex.photo = photo; await save(ex); return json(res, 200, { phrase: ex, merged: true }); }
      if (all.length >= MAX_PHRASES) return json(res, 429, { error: 'Troppe frasi' });
      const p = { id: randomUUID(), text, count: 1, photo, created: Date.now() };
      await save(p);
      return json(res, 201, { phrase: p });
    }

    if (action === 'inc') {
      if (!isId(body.id)) return json(res, 400, { error: 'id' });
      const p = (await loadAll()).find(x => x.id === body.id);
      if (!p) return json(res, 404, { error: 'Non trovata' });
      p.count++; await save(p);
      return json(res, 200, { phrase: p });
    }

    if (action === 'del') {
      if (!isAdmin(body.key)) return json(res, 403, { error: 'Solo chi gestisce il sito può eliminare' });
      if (!isId(body.id)) return json(res, 400, { error: 'id' });
      const p = (await loadAll()).find(x => x.id === body.id);
      if (!p) return json(res, 404, { error: 'Non trovata' });
      const urls = [];
      const r = await list({ prefix: `${PREFIX}${p.id}.json` }); urls.push(...r.blobs.map(b => b.url));
      if (p.photo && /^https:\/\/[a-z0-9.-]+\.blob\.vercel-storage\.com\/foto-classe\//.test(p.photo)) urls.push(p.photo);
      if (urls.length) await del(urls);
      return json(res, 200, { ok: true });
    }

    if (action === 'check') return json(res, isAdmin(body.key) ? 200 : 403, { ok: isAdmin(body.key) });

    return json(res, 400, { error: 'azione' });
  } catch (e) {
    console.error(e);
    return json(res, 500, { error: 'Errore del server, riprova' });
  }
}
