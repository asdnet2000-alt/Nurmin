// الاتصال بقاعدة SQL Server (نفس منطق تطبيق أندرويد)
const sql = require('mssql');

const TABLE = 'MainFile_M';
const BANK_COLS = ['vpay', 'ipay', 'spay', 'tpay', 'dpay', 'mpay', 'apay'];
const DATE_TYPES = ['datetime', 'smalldatetime', 'date', 'datetime2'];

let pool = null;

function config() {
  const e = process.env;
  const missing = ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASS'].filter(k => !e[k]);
  if (missing.length) throw new Error('متغيرات البيئة ناقصة في الخادم: ' + missing.join(', '));
  return {
    server: e.DB_HOST,
    port: parseInt(e.DB_PORT || '1433', 10),
    database: e.DB_NAME,
    user: e.DB_USER,
    password: e.DB_PASS,
    options: { encrypt: false, trustServerCertificate: true },
    connectionTimeout: 15000,
    requestTimeout: 60000,
    pool: { max: 5, min: 0, idleTimeoutMillis: 30000 }
  };
}

async function getPool() {
  if (pool && pool.connected) return pool;
  const p = new sql.ConnectionPool(config());
  p.on('error', () => { pool = null; });
  await p.connect();
  pool = p;
  return pool;
}

// ينفّذ عملية، وإن انقطع الاتصال يعيد المحاولة مرة واحدة
async function run(fn) {
  try {
    return await fn(await getPool());
  } catch (e) {
    if (e && (e.code === 'ECONNCLOSED' || e.code === 'ESOCKET' || e.code === 'ENOTOPEN' || e.code === 'ETIMEOUT')) {
      pool = null;
      return await fn(await getPool());
    }
    throw e;
  }
}

const esc = n => '[' + String(n).replace(/\]/g, ']]') + ']';
const num = c => `ISNULL(CAST(${esc(c)} AS DECIMAL(19,4)), 0)`;

async function columnsOf(p, table) {
  const r = await p.request().input('t', sql.NVarChar(200), table).query(
    'SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = @t ORDER BY ORDINAL_POSITION');
  const m = new Map();
  for (const row of r.recordset) m.set(row.COLUMN_NAME.toLowerCase(), { name: row.COLUMN_NAME, type: String(row.DATA_TYPE).toLowerCase() });
  return m;
}

let mainColsCache = null, mainColsAt = 0;
async function mainCols(p) {
  if (!mainColsCache || Date.now() - mainColsAt > 5 * 60 * 1000) {
    mainColsCache = await columnsOf(p, TABLE);
    mainColsAt = Date.now();
  }
  return mainColsCache;
}

// ---------------- الأصناف ----------------
async function items(q, opts = {}) {
  return run(async p => {
    const cols = await mainCols(p);
    let priceName = cols.has('price') ? cols.get('price').name : null;
    if (!priceName) for (const [k, v] of cols) if (k.includes('price')) { priceName = v.name; break; }
    const priceExpr = priceName ? `CAST(${esc(priceName)} AS NVARCHAR(50))` : 'NULL';
    const picExpr = cols.has('itempic')
      ? 'CASE WHEN itempic IS NULL THEN 0 WHEN DATALENGTH(itempic) = 0 THEN 0 ELSE 1 END' : '0';
    const st4 = cols.has('st4') ? 'CAST(st4 AS NVARCHAR(50))' : 'NULL';

    // opts.onlyPic: الأصناف التي لها صورة فقط (للكتالوج العام)
    if (opts.onlyPic && !cols.has('itempic')) return [];
    let text = `SELECT TOP ${opts.onlyPic || opts.catalog ? 5000 : 1000}
        CAST(ItemName AS NVARCHAR(300)) AS itemName,
        CAST(ItemCode AS NVARCHAR(100)) AS itemCode,
        CAST(Artq AS NVARCHAR(100)) AS artq,
        ${priceExpr} AS price,
        CAST(st1 AS NVARCHAR(50)) AS q1,
        CAST(st2 AS NVARCHAR(50)) AS q2,
        CAST(st3 AS NVARCHAR(50)) AS q3,
        ${st4} AS q4,
        ${picExpr} AS hasPic
      FROM ${TABLE}`;
    const req = p.request();
    const where = [];
    if (q) {
      where.push('(ItemName LIKE @q OR ItemCode LIKE @q OR Artq LIKE @q)');
      req.input('q', sql.NVarChar(300), '%' + q + '%');
    }
    if (opts.onlyPic) where.push('itempic IS NOT NULL AND DATALENGTH(itempic) > 0');
    if (where.length) text += ' WHERE ' + where.join(' AND ');
    text += " ORDER BY CASE WHEN ItemName IS NULL OR LTRIM(RTRIM(ItemName)) = '' THEN 1 ELSE 0 END, ItemName, Artq";
    const r = await req.query(text);
    return r.recordset.map(x => ({ ...x, hasPic: Number(x.hasPic) === 1 }));
  });
}

// ---------------- الصور ----------------
const KEY_COLS = { ItemCode: 'ItemCode', Artq: 'Artq' };

async function getImage(col, val) {
  const c = KEY_COLS[col];
  if (!c || !val) return null;
  return run(async p => {
    const cols = await mainCols(p);
    if (!cols.has('itempic')) return null;
    const r = await p.request().input('v', sql.NVarChar(200), val)
      .query(`SELECT TOP 1 itempic FROM ${TABLE} WHERE ${c} = @v AND itempic IS NOT NULL`);
    const b = r.recordset[0] && r.recordset[0].itempic;
    return b && b.length ? b : null;
  });
}

async function saveImage(col, val, buf) {
  const c = KEY_COLS[col];
  if (!c || !val) throw new Error('صنف غير معروف');
  return run(async p => {
    // إنشاء العمود إن لم يكن موجوداً (في دفعة مستقلة قبل التحديث)
    await p.request().query(
      `IF COL_LENGTH('${TABLE}','itempic') IS NULL ALTER TABLE ${TABLE} ADD itempic VARBINARY(MAX) NULL`);
    mainColsCache = null;
    await p.request().input('b', sql.VarBinary(sql.MAX), buf).input('v', sql.NVarChar(200), val)
      .query(`UPDATE ${TABLE} SET itempic = @b WHERE ${c} = @v`);
  });
}

// ---------------- التقرير ----------------
async function report(from, to, tableOverride) {
  return run(async p => {
    let table, cols;
    if (tableOverride && tableOverride.trim()) {
      table = tableOverride.trim();
      cols = await columnsOf(p, table);
      if (!cols.size) throw new Error(`الجدول '${table}' غير موجود في القاعدة`);
    } else {
      const r = await p.request().query(
        `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.COLUMNS
         WHERE LOWER(COLUMN_NAME) IN ('indate','stno','tot','paid','rem')
         GROUP BY TABLE_NAME HAVING COUNT(DISTINCT LOWER(COLUMN_NAME)) = 5`);
      const cands = r.recordset.map(x => x.TABLE_NAME);
      if (!cands.length) throw new Error('لم أجد جدولاً فيه الأعمدة tot و paid و rem و indate و stno. اكتب اسم الجدول في الإعدادات (قسم التقرير).');
      let best = null, bestN = -1;
      for (const t of cands) {
        const c = await columnsOf(p, t);
        const n = BANK_COLS.filter(b => c.has(b)).length;
        if (n > bestN) { best = t; bestN = n; }
      }
      table = best;
      cols = await columnsOf(p, table);
    }
    const need = n => {
      if (!cols.has(n)) throw new Error(`العمود ${n} غير موجود في الجدول ${table}`);
      return cols.get(n).name;
    };
    const totCol = need('tot');
    const cashCol = need('paid'), remCol = need('rem'), stCol = need('stno');
    const dateInfo = cols.get('indate');
    if (!dateInfo) throw new Error(`العمود indate غير موجود في الجدول ${table}`);
    if (!DATE_TYPES.includes(dateInfo.type)) throw new Error(`العمود indate نوعه ${dateInfo.type} وليس تاريخاً`);

    const bank = BANK_COLS.filter(b => cols.has(b)).map(b => cols.get(b).name);
    const bankExpr = bank.length ? bank.map(num).join(' + ') : '0';
    const opt = n => (cols.has(n) ? num(cols.get(n).name) : '0');
    const d = esc(dateInfo.name);

    const text = `SELECT CAST(${esc(stCol)} AS NVARCHAR(50)) AS stno,
        SUM(${num(totCol)}) AS tot, SUM(${num(cashCol)}) AS cash, SUM(${bankExpr}) AS bank, SUM(${num(remCol)}) AS rem,
        SUM(${opt('ret')}) AS ret, SUM(${opt('popr')}) AS expense,
        SUM(${opt('inisal')}) AS debtCash, SUM(${opt('inisalv')}) AS debtBank
      FROM ${esc(table)}
      WHERE ${d} >= CAST(@f AS DATETIME) AND ${d} < DATEADD(day, 1, CAST(@t AS DATETIME))
      GROUP BY ${esc(stCol)} ORDER BY ${esc(stCol)}`;
    const r = await p.request().input('f', sql.VarChar(8), from).input('t', sql.VarChar(8), to).query(text);
    // tot لكل مخزن لكل يوم (للمخطط اليومي)
    const dayText = `SELECT CAST(${esc(stCol)} AS NVARCHAR(50)) AS stno, CONVERT(VARCHAR(10), ${d}, 120) AS day,
        SUM(${num(totCol)}) AS tot
      FROM ${esc(table)}
      WHERE ${d} >= CAST(@f AS DATETIME) AND ${d} < DATEADD(day, 1, CAST(@t AS DATETIME))
      GROUP BY ${esc(stCol)}, CONVERT(VARCHAR(10), ${d}, 120)`;
    const dr = await p.request().input('f', sql.VarChar(8), from).input('t', sql.VarChar(8), to).query(dayText);
    const daily = dr.recordset.map(x => ({ stno: x.stno == null ? '-' : String(x.stno), day: x.day, tot: +x.tot || 0 }));
    return { table, daily, rows: r.recordset.map(x => ({
      stno: x.stno == null ? '-' : String(x.stno),
      tot: +x.tot || 0, cash: +x.cash || 0, bank: +x.bank || 0, rem: +x.rem || 0, ret: +x.ret || 0,
      expense: +x.expense || 0, debtCash: +x.debtCash || 0, debtBank: +x.debtBank || 0
    })) };
  });
}

module.exports = { items, getImage, saveImage, report };
