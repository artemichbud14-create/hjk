/* HJK Market — сервер загрузки и публикации файлов (до 1 ГБ) */
'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const DATA = path.join(ROOT, 'data');
const TMP = path.join(DATA, 'uploads');
const FILES = path.join(DATA, 'files');
const DB_PATH = path.join(DATA, 'db.json');
const INDEX = path.join(ROOT, 'index.html');

const MAX_SIZE = 1024 * 1024 * 1024; // 1 ГБ
const CHUNK_SIZE = 8 * 1024 * 1024;  // 8 МБ на чанк
const STALE_MS = 24 * 60 * 60 * 1000; // чистка незавершённых загрузок

fs.mkdirSync(TMP, { recursive: true });
fs.mkdirSync(FILES, { recursive: true });

/* ---------- база (JSON) ---------- */
let db = { publications: {}, uploads: {} };
try {
  const raw = fs.readFileSync(DB_PATH, 'utf8');
  const parsed = JSON.parse(raw);
  if (parsed && typeof parsed === 'object') {
    db.publications = parsed.publications || {};
    db.uploads = parsed.uploads || {};
  }
} catch (_) { /* первая запуск */ }

let saveTimer = null;
function saveDb() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { fs.writeFileSync(DB_PATH, JSON.stringify(db)); } catch (e) { console.error('db save error', e); }
  }, 100);
}
function saveDbNow() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  try { fs.writeFileSync(DB_PATH, JSON.stringify(db)); } catch (e) { console.error('db save error', e); }
}

/* уборка зависших загрузок при старте */
(function cleanupStale() {
  const now = Date.now();
  for (const [id, u] of Object.entries(db.uploads)) {
    if (!u || now - (u.startedAt || 0) > STALE_MS) {
      try { if (u && u.file) fs.unlinkSync(u.file); } catch (_) {}
      delete db.uploads[id];
    }
  }
  saveDbNow();
})();

const app = express();
app.disable('x-powered-by');

/* CORS (для зеркала на GitHub Pages) + preflight */
app.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET,POST,PUT,OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

/* не отдаём служебные каталоги */
app.use((req, res, next) => {
  const p = req.path;
  if (p.startsWith('/data') || p.startsWith('/node_modules') ||
      p === '/server.js' || p === '/package-lock.json' || p === '/package.json') {
    return res.status(404).end();
  }
  next();
});

function bad(res, msg, code) { res.status(code || 400).json({ error: msg }); }
function clean(s, max) {
  return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

/* ---------- API ---------- */

app.get('/api/health', (req, res) => {
  res.json({ ok: true, max: MAX_SIZE, chunk: CHUNK_SIZE });
});

/* 1) начать загрузку */
app.post('/api/uploads', express.json({ limit: '256kb' }), (req, res) => {
  const b = req.body || {};
  const name = clean(b.name, 200);
  const size = Number(b.size);
  if (!name) return bad(res, 'Не указано имя файла');
  if (!Number.isFinite(size) || size < 0) return bad(res, 'Некорректный размер файла');
  if (size > MAX_SIZE) return bad(res, 'Файл больше 1 ГБ. Максимальный размер — 1 ГБ.');

  const uploadId = crypto.randomBytes(12).toString('hex');
  db.uploads[uploadId] = {
    startedAt: Date.now(),
    received: 0,
    expected: size,
    nextChunk: 0,
    file: path.join(TMP, uploadId),
    meta: {
      name,
      size,
      type: clean(b.type, 120),
      description: clean(b.description, 2000),
      author: clean(b.author, 100) || 'Аноним',
      publish: b.publish !== false
    }
  };
  saveDbNow();
  res.json({ uploadId, chunkSize: CHUNK_SIZE, max: MAX_SIZE });
});

/* 2) принять чанк (строго по порядку) */
function handleChunk(req, res) {
  const u = db.uploads[req.params.id];
  if (!u) return bad(res, 'Загрузка не найдена или устарела', 404);
  const n = Number(req.params.n);
  if (!Number.isInteger(n) || n !== u.nextChunk) {
    return res.status(409).json({ error: 'Чанк не в порядке', expect: u.nextChunk });
  }
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (u.received + buf.length > u.expected) return bad(res, 'Файл больше заявленного размера', 413);
  if (u.received + buf.length > MAX_SIZE) return bad(res, 'Файл больше 1 ГБ', 413);

  try {
    fs.appendFileSync(u.file, buf);
  } catch (e) {
    console.error('chunk write error', e);
    return bad(res, 'Ошибка записи на сервер', 500);
  }
  u.received += buf.length;
  u.nextChunk += 1;
  saveDb();
  res.json({ received: u.received, expected: u.expected, done: u.received >= u.expected });
}
const chunkMw = express.raw({ type: () => true, limit: '16mb' });
app.put('/api/uploads/:id/chunk/:n', chunkMw, handleChunk);
app.post('/api/uploads/:id/chunk/:n', chunkMw, handleChunk);

/* 3) завершить → публикация + ссылка */
app.post('/api/uploads/:id/complete', (req, res) => {
  const id = req.params.id;
  const u = db.uploads[id];
  if (!u) return bad(res, 'Загрузка не найдена или устарела', 404);

  let actual = 0;
  try { actual = fs.existsSync(u.file) ? fs.statSync(u.file).size : 0; } catch (_) {}
  if (actual !== u.expected) {
    return res.status(400).json({ error: 'Файл не докачан', received: actual, expected: u.expected });
  }

  const pubId = crypto.randomBytes(8).toString('hex');
  const ext = (path.extname(u.meta.name).slice(1).match(/^[A-Za-z0-9]{1,10}$/) || [''])[0];
  const stored = pubId + (ext ? '.' + ext.toLowerCase() : '');
  try {
    if (!fs.existsSync(u.file)) fs.writeFileSync(u.file, '');
    fs.renameSync(u.file, path.join(FILES, stored));
  } catch (e) {
    console.error('finalize error', e);
    return bad(res, 'Не удалось сохранить файл', 500);
  }

  const pub = Object.assign({}, u.meta, {
    id: pubId,
    file: stored,
    downloads: 0,
    date: Date.now()
  });
  db.publications[pubId] = pub;
  delete db.uploads[id];
  saveDbNow();

  res.json({ id: pubId, name: pub.name, size: pub.size, publish: pub.publish });
});

/* список публикаций (магазин) */
app.get('/api/publications', (req, res) => {
  const items = Object.values(db.publications)
    .filter(p => p && p.publish)
    .sort((a, b) => (b.date || 0) - (a.date || 0))
    .map(p => ({
      id: p.id, name: p.name, size: p.size, type: p.type,
      description: p.description, author: p.author,
      downloads: p.downloads || 0, date: p.date
    }));
  const bytes = items.reduce((s, p) => s + (p.size || 0), 0);
  res.json({ items, total: items.length, bytes });
});

/* метаданные одной публикации */
app.get('/api/publications/:id', (req, res) => {
  const p = db.publications[req.params.id];
  if (!p) return res.status(404).json({ error: 'Файл не найден' });
  res.json({
    id: p.id, name: p.name, size: p.size, type: p.type,
    description: p.description, author: p.author,
    downloads: p.downloads || 0, date: p.date
  });
});

/* скачивание */
app.get('/api/publications/:id/download', (req, res) => {
  const p = db.publications[req.params.id];
  if (!p) return res.status(404).json({ error: 'Файл не найден' });
  const fp = path.join(FILES, p.file);
  if (!fs.existsSync(fp)) return res.status(404).json({ error: 'Файл отсутствует на сервере' });

  p.downloads = (p.downloads || 0) + 1;
  saveDb();
  res.download(fp, p.name);
});

/* ---------- статика (интерфейс) ---------- */
app.use(express.static(ROOT, { index: 'index.html', extensions: ['html'] }));

/* всё, что не API, — главная страница */
app.use((req, res, next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api/')) return res.sendFile(INDEX);
  next();
});

app.use((req, res) => res.status(404).json({ error: 'Не найдено' }));

/* eslint-disable no-unused-vars */
app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'Внутренняя ошибка сервера' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`HJK Market запущен: http://0.0.0.0:${PORT} (лимит ${MAX_SIZE} байт)`);
});
