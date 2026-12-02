// الكتالوج العام (لصفحة فيسبوك): كل صنف له كمية (مع صورة أو بدونها)، مع السعر وأماكن التوفر
const db = require('./db');

function config() {
  const e = process.env;
  const names = (e.STORE_NAMES || '').split(/[,،]/).map(x => x.trim());
  const def = ['مخزن 1', 'مخزن 2', 'مخزن 3', ''];
  return {
    shopName: e.SHOP_NAME || 'متجر أحذية وحقائب',
    description: e.SHOP_DESC || 'تشكيلة من الأحذية والحقائب بأسعار مناسبة، تصفّح الأصناف والأسعار وأماكن التوفر.',
    whatsapp: String(e.WHATSAPP || '').replace(/\D/g, ''),
    // رقم واتساب لكل مخزن: WHATSAPP_1 .. WHATSAPP_4 (وإن لم يوجد يُستخدم WHATSAPP العام)
    whatsappStores: [1, 2, 3, 4].map(i => String(e['WHATSAPP_' + i] || '').replace(/\D/g, '')),
    phone: e.PHONE || '',
    currency: e.CURRENCY || 'د.ل',
    currencyCode: e.CURRENCY_CODE || 'LYD',
    showQty: e.SHOW_QTY === '1',
    storeNames: def.map((d, i) => (names[i] || d))
  };
}

const qty = v => { const n = parseFloat(String(v == null ? '' : v).trim()); return isNaN(n) ? 0 : n; };

function toPublic(it, c) {
  let col = null, val = null;
  if (it.itemCode && String(it.itemCode).trim()) { col = 'ItemCode'; val = String(it.itemCode).trim(); }
  else if (it.artq && String(it.artq).trim()) { col = 'Artq'; val = String(it.artq).trim(); }
  if (!col) return null;
  const qs = [it.q1, it.q2, it.q3, it.q4];
  const stores = [], idx = [];
  let total = 0;
  qs.forEach((q, i) => {
    if (i === 3 && !c.storeNames[3]) return;       // المخزن الرابع بلا اسم = غير معروض
    const n = qty(q);
    if (n > 0) { stores.push(c.storeNames[i] || ('مخزن ' + (i + 1))); idx.push(i); total += n; }
  });
  const price = parseFloat(it.price);
  const name = it.itemName && String(it.itemName).trim();
  const artq = it.artq && String(it.artq).trim();
  const barcode = it.itemCode && String(it.itemCode).trim();
  return {
    id: val, col, title: name || String(it.artq || val),
    code: artq || null, barcode: barcode || null, hasPic: !!it.hasPic,
    price: !isNaN(price) && price > 0 ? price : null,
    inStock: total > 0, stores, idx,
    qty: c.showQty ? total : undefined
  };
}

let cache = { at: 0, data: null };
async function list() {
  if (cache.data && Date.now() - cache.at < 60 * 1000) return cache.data;
  const c = config();
  const rows = await db.items('', { catalog: true });
  const data = rows.map(r => toPublic(r, c)).filter(x => x && x.inStock)
    .sort((a, b) => (b.hasPic - a.hasPic));   // الأصناف ذات الصور أولاً (الترتيب بالاسم محفوظ داخل كل مجموعة)
  cache = { at: Date.now(), data };
  return data;
}

const csv = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';

// ملف منتجات لـ Meta Commerce Manager (اختياري)
async function feed(base) {
  const c = config();
  const rows = (await list()).filter(x => x.price != null && x.hasPic);
  const head = ['id', 'title', 'description', 'availability', 'condition', 'price', 'link', 'image_link', 'brand'];
  const lines = [head.join(',')];
  for (const x of rows) {
    lines.push([
      x.id, x.title, x.title + ' - ' + c.shopName,
      x.inStock ? 'in stock' : 'out of stock', 'new',
      x.price.toFixed(2) + ' ' + c.currencyCode,
      base + '/catalog?q=' + encodeURIComponent(x.id),
      base + '/public/image?col=' + x.col + '&val=' + encodeURIComponent(x.id),
      c.shopName
    ].map(csv).join(','));
  }
  return lines.join('\n');
}

module.exports = { config, list, feed };
