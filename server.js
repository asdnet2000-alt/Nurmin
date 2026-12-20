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

// ================= الكتالوج العام (بدون مفتاح، لصفحة فيسبوك) =================
app.set('trust proxy', true);
const cat = require('./catalog');
const fs = require('fs');
const hits = new Map();
function limit(max) {               // حد بسيط لعدد الطلبات من نفس العنوان في الدقيقة
  return (req, res, next) => {
    const k = req.ip + req.path, now = Date.now();
    const h = hits.get(k);
    if (!h || now > h.reset) hits.set(k, { n: 1, reset: now + 60000 });
    else if (++h.n > max) return res.status(429).json({ error: 'طلبات كثيرة، حاول بعد قليل' });
    next();
  };
}
const htmlEsc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

app.get('/public/config', (req, res) => {
  const c = cat.config();
  res.json({ shopName: c.shopName, description: c.description, whatsapp: c.whatsapp, whatsappStores: c.whatsappStores,
             phone: c.phone, currency: c.currency, showQty: c.showQty,
             headerBg: !!pickImg('HEADER_BG'), logo: !!logoFile(), pageFade: !pickImg('LOGO_IMAGE') && !pickImg('HEADER_BG') && !!pickImg('SHOP_IMAGE') });
});
app.get('/public/items', limit(60), wrap(async (req, res) => {
  res.set('Cache-Control', 'public, max-age=30');
  res.json(await cat.list());
}));
app.get('/public/image', wrap(async (req, res) => {
  const buf = await db.getImage(String(req.query.col || ''), String(req.query.val || ''));
  if (!buf) return res.status(404).end();
  res.set('Content-Type', 'image/jpeg');
  res.set('Cache-Control', 'public, max-age=3600');
  res.send(buf);
}));
app.get('/feed.csv', limit(20), wrap(async (req, res) => {
  const base = req.protocol + '://' + req.get('host');
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.send('\ufeff' + await cat.feed(base));
}));
// صورة المحل (للمعاينة عند مشاركة الرابط): يحددها المتغير SHOP_IMAGE باسم ملف مرفوع في المستودع
app.get('/shop-image', (req, res) => {
  const name = path.basename(String(process.env.SHOP_IMAGE || ''));
  const ok = /^[\w.-]+\.(png|jpe?g|webp)$/i.test(name) && fs.existsSync(path.join(__dirname, name));
  res.set('Cache-Control', 'public, max-age=300');
  res.sendFile(path.join(__dirname, ok ? name : 'og.png'));
});
// صور الواجهة: HEADER_BG (خلفية الرأس) و LOGO_IMAGE (الشعار يمين ويسار العنوان؛ وإن لم يُحدَّد يُستخدم SHOP_IMAGE)
const pickImg = n => {
  const want = path.basename(String(process.env[n] || '')).trim().toLowerCase();
  if (!/^[\w.-]+\.(png|jpe?g|webp)$/.test(want)) return null;
  try { return fs.readdirSync(__dirname).find(f => f.toLowerCase() === want) || null; } catch (e) { return null; }
};
const logoFile = () => pickImg('LOGO_IMAGE') || pickImg('SHOP_IMAGE');
app.get('/header-bg', (req, res) => {
  const n = pickImg('HEADER_BG'); if (!n) return res.sendStatus(404);
  res.set('Cache-Control', 'public, max-age=300'); res.sendFile(path.join(__dirname, n));
});
app.get('/logo-image', (req, res) => {
  const n = logoFile(); if (!n) return res.sendStatus(404);
  res.set('Cache-Control', 'public, max-age=300'); res.sendFile(path.join(__dirname, n));
});
const catalogHtml = fs.readFileSync(path.join(__dirname, 'catalog.html'), 'utf8');
app.get('/catalog', (req, res) => {
  const c = cat.config(), base = req.protocol + '://' + req.get('host');
  res.type('html').send(catalogHtml
    .replace(/\{\{SHOP_NAME\}\}/g, htmlEsc(c.shopName))
    .replace(/\{\{DESC\}\}/g, htmlEsc(c.description))
    .replace(/\{\{BASE\}\}/g, base));
});

// ملفات الواجهة (قائمة محددة فقط حتى لا تظهر ملفات الخادم)
const PUBLIC_FILES = ['index.html', 'manifest.json', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'og.png'];
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
for (const f of PUBLIC_FILES) app.get('/' + f, (req, res) => res.sendFile(path.join(__dirname, f)));

const port = process.env.PORT || 8080;
app.listen(port, () => console.log('Listening on ' + port));
