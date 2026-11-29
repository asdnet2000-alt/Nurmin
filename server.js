const express = require('express');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');

const app = express();
const KEY = process.env.ACCESS_KEY || '';

function same(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

app.get('/health', (req, res) => res.send('ok'));

// كل مسارات /api تحتاج مفتاح الدخول
app.use('/api', (req, res, next) => {
  if (!KEY) return res.status(500).json({ error: 'لم يتم ضبط ACCESS_KEY في الخادم' });
  const k = req.get('x-key') || req.query.k || '';
  if (!same(k, KEY)) return res.status(401).json({ error: 'unauthorized' });
  next();
});

const wrap = fn => (req, res) => fn(req, res).catch(e => {
  console.error(e);
  res.status(500).json({ error: e && e.message ? e.message : 'خطأ' });
});

app.get('/api/items', wrap(async (req, res) => {
  res.json(await db.items(String(req.query.q || '').trim()));
}));

app.get('/api/image', wrap(async (req, res) => {
  const buf = await db.getImage(String(req.query.col || ''), String(req.query.val || ''));
  if (!buf) return res.status(404).end();
  res.set('Content-Type', 'image/jpeg');
  res.set('Cache-Control', 'private, max-age=86400');
  res.send(buf);
}));

app.put('/api/image', express.raw({ type: '*/*', limit: '4mb' }), wrap(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'لا توجد صورة' });
  await db.saveImage(String(req.query.col || ''), String(req.query.val || ''), req.body);
  res.json({ ok: true, size: req.body.length });
}));

app.get('/api/report', wrap(async (req, res) => {
  const from = String(req.query.from || ''), to = String(req.query.to || '');
  if (!/^\d{8}$/.test(from) || !/^\d{8}$/.test(to)) return res.status(400).json({ error: 'تاريخ غير صحيح' });
  res.json(await db.report(from, to, String(req.query.table || '')));
}));

app.use(express.static(path.join(__dirname, 'public')));

const port = process.env.PORT || 8080;
app.listen(port, () => console.log('Listening on ' + port));
