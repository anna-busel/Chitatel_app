const CrmProduct = require('../models/CrmProduct');
const CrmOrder = require('../models/CrmOrder');
const Book = require('../../models/Book');
const Package = require('../../models/Package');
const ClubMonth = require('../../models/ClubMonth');
const { untilEndOfMskDay, mskYmd } = require('../../utils/msk');
const { AppError } = require('../../middleware/error');
const { normalizeMonthKey, parseMonthKey } = require('../../services/entitlement.service');

/**
 * Продукты CRM (CRM-PLAN E1, 01.12.2026): список по разделам, карточка,
 * создание и правка, архив, «Продавать отдельно» разбор прошедшего месяца.
 *
 * Что продукт открывает — CrmProduct.grant (выдаёт access.service.applyOrder).
 * Здесь — проверка, что grant ссылается на существующие разборы/пакет, и
 * подсказки по правилу App Store 3.1.3(b) (L8): контент, который откроется в
 * приложении, должен продаваться и в App Store. Подсказка не блокирует
 * сохранение — продажа на сайте возможна, команда видит, что завести.
 */

const bad = (message, status = 400) => new AppError('VALIDATION_ERROR', message, status);

const CAT_LABEL = { club: 'Клуб', content: 'Разборы и пакеты', card: 'Баланс и клубные карты', other: 'Вне клуба' };
const MONTHS_RU = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const MONTHS_FULL = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
];
// Сколько заказов считать продажей: оплачен полностью или выдан за 0.
const SOLD = ['paid', 'free', 'partial', 'confirm'];
const SLUG_RX = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;

const monthLabel = (key) => {
  const p = parseMonthKey(key);
  return p ? `${MONTHS_RU[p.month - 1]} ${p.year}` : String(key);
};

const ruDate = (d) => {
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) {return '';}
  const dd = String(x.getUTCDate()).padStart(2, '0');
  const mm = String(x.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}.${mm}.${x.getUTCFullYear()}`;
};

/** Текущий клубный месяц по Москве (клуб живёт по Москве). */
function currentMonthPair(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Moscow', year: 'numeric', month: 'numeric' })
    .formatToParts(now)
    .reduce((acc, p) => ({ ...acc, [p.type]: Number(p.value) }), {});
  return { year: parts.year, month: parts.month };
}

/* ------------------------------------------------------------------ *
 *                           ПОДПИСИ В СПИСКЕ                          *
 * ------------------------------------------------------------------ */

/**
 * «Открывает в приложении» одной строкой.
 * ctx — { books: Map(slug → {title}), packages: Map(slug → {title}) }.
 */
function grantText(p, ctx = {}) {
  const g = p.grant || {};
  const books = ctx.books || new Map();
  const packages = ctx.packages || new Map();
  switch (g.type) {
    case 'month':
      return 'Клуб: месяц оплаты';
    case 'months': {
      const ms = (g.months || []).map(monthLabel);
      return ms.length ? `Клуб: ${ms.join(', ')}` : 'Клуб: месяцы не заданы';
    }
    case 'year':
      return 'Клуб: 12 месяцев';
    case 'book': {
      const titles = (g.bookSlugs || []).map((s) => (books.get(s) ? books.get(s).title : s));
      return titles.length ? `Разбор: ${titles.join(', ')}` : 'Разбор не выбран';
    }
    case 'pack': {
      const pk = packages.get(g.packageSlug);
      return `Пакет: ${pk ? pk.title : g.packageSlug || 'не выбран'}`;
    }
    case 'tier2':
      return 'Тариф 2: зум этого месяца (вне приложения)';
    case 'deposit':
      return g.deposit ? `Баланс +${g.deposit} BYN` : 'Баланс: сумма оплаты';
    default:
      return p.tgLink ? 'Вне приложения · Telegram-канал' : 'Вне приложения';
  }
}

/** Срок доступа одной строкой. */
function termText(p) {
  const g = (p.grant || {}).type;
  if (g === 'month') {return 'месяц';}
  if (g === 'months') {return `${(p.grant.months || []).length} мес.`;}
  if (g === 'year') {return '12 месяцев';}
  if (g === 'deposit' || g === 'tier2') {return '—';}
  const t = p.term || {};
  if (t.mode === 'date' && t.date) {return `до ${ruDate(t.date)}`;}
  if (t.mode === 'months' && t.n) {return `${t.n} мес. с оплаты`;}
  return 'навсегда';
}

function storesText(p) {
  const a = p.appleProductId;
  const g = p.googleProductId;
  if (!a && !g) {return '—';}
  if (a && (!g || g === a)) {return a;}
  return [a && `App Store: ${a}`, g && `Google: ${g}`].filter(Boolean).join(' · ');
}

/**
 * Что нужно уточнить или завести (L8). Возвращает массив строк.
 * ctx — как в grantText, с appleProductId у книг и пакетов.
 */
function productWarnings(p, ctx = {}) {
  const out = [];
  const g = p.grant || {};
  const books = ctx.books || new Map();
  const packages = ctx.packages || new Map();
  if (g.type === 'book') {
    const slugs = g.bookSlugs || [];
    if (!slugs.length) {out.push('Не выбран разбор');}
    slugs.forEach((s) => {
      const b = books.get(s);
      if (!b) {out.push(`Разбор «${s}» не найден в приложении`);}
      else if (!b.appleProductId) {out.push(`«${b.title}» не продаётся в App Store — завести`);}
    });
  }
  if (g.type === 'pack') {
    const pk = packages.get(g.packageSlug);
    if (!g.packageSlug) {out.push('Не выбран пакет');}
    else if (!pk) {out.push(`Пакет «${g.packageSlug}» не найден в приложении`);}
    else if (!pk.appleProductId) {out.push(`Пакет «${pk.title}» не продаётся в App Store — завести`);}
  }
  if (g.type === 'months' && !(g.months || []).length) {out.push('Не заданы месяцы клуба');}
  if (p.price === null && !['deposit'].includes(g.type) && !p.ask) {
    out.push('Цена «по договорённости» — сумму вводит менеджер');
  }
  if (p.ask) {out.unshift(p.ask);}
  return out;
}

/** E6: цены для lava.top (RUB, USD) — только заданные. */
const ALT_CURS = ['RUB', 'USD'];
function altOf(p) {
  const a = (p && p.altPrices) || {};
  return { RUB: a.RUB > 0 ? a.RUB : null, USD: a.USD > 0 ? a.USD : null };
}

const isArchived = (p) => Boolean(p.archivedAt) || !p.active;

/** Строка списка. */
function productRow(p, ctx, sold) {
  const warnings = productWarnings(p, ctx);
  return {
    id: String(p._id),
    name: p.name,
    slug: p.slug,
    cat: p.cat,
    catLabel: CAT_LABEL[p.cat] || p.cat,
    price: p.price,
    cur: p.cur,
    altPrices: altOf(p),
    grantType: (p.grant || {}).type || 'none',
    grant: grantText(p, ctx),
    term: termText(p),
    stores: storesText(p),
    active: Boolean(p.active) && !p.archivedAt,
    archived: isArchived(p),
    hasTg: Boolean(p.tgLink),
    ask: warnings[0] || '',
    warnings,
    sold: sold || 0,
  };
}

/** Чипы списка: какая строка в какой попадает. */
function passChip(row, chip) {
  if (chip === 'off') {return row.archived;}
  if (row.archived) {return false;}
  if (chip === 'all' || !chip) {return true;}
  if (chip === 'ask') {return row.warnings.length > 0;}
  return row.cat === chip;
}

const CHIPS = ['all', 'club', 'content', 'card', 'other', 'ask', 'off'];

/* ------------------------------------------------------------------ *
 *                          КАТАЛОГ ПРИЛОЖЕНИЯ                         *
 * ------------------------------------------------------------------ */

async function catalogCtx() {
  const [books, packages] = await Promise.all([
    Book.find({}).select('title author bookSlug appleProductId priceUsd isPublished isFree').lean(),
    Package.find({}).select('title packageSlug appleProductId bookSlugs priceByn priceUsd isPublished').lean(),
  ]);
  return {
    books: new Map(books.filter((b) => b.bookSlug).map((b) => [b.bookSlug, b])),
    packages: new Map(packages.filter((p) => p.packageSlug).map((p) => [p.packageSlug, p])),
  };
}

async function soldCounts(ids) {
  if (!ids.length) {return new Map();}
  const rows = await CrmOrder.aggregate([
    { $match: { productId: { $in: ids }, status: { $in: SOLD } } },
    { $group: { _id: '$productId', n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
}

/** GET /products → { items, counts, chip } */
async function listProducts({ chip = 'all', q = '' } = {}) {
  const c = CHIPS.includes(chip) ? chip : 'all';
  const [products, ctx] = await Promise.all([
    CrmProduct.find({}).sort({ cat: 1, name: 1 }).lean(),
    catalogCtx(),
  ]);
  const sold = await soldCounts(products.map((p) => p._id));
  const needle = String(q || '').trim().toLowerCase();
  const rows = products
    .map((p) => productRow(p, ctx, sold.get(String(p._id))))
    .filter((r) => !needle || r.name.toLowerCase().includes(needle) || r.slug.includes(needle));
  const counts = Object.fromEntries(CHIPS.map((k) => [k, rows.filter((r) => passChip(r, k)).length]));
  return { chip: c, counts, items: rows.filter((r) => passChip(r, c)) };
}

/** Карточка продукта для формы. */
function productCard(p, ctx) {
  const g = p.grant || {};
  return {
    id: String(p._id),
    name: p.name,
    slug: p.slug,
    cat: p.cat,
    price: p.price,
    cur: p.cur,
    altPrices: altOf(p),
    active: Boolean(p.active) && !p.archivedAt,
    archived: isArchived(p),
    desc: p.desc || '',
    letter: p.letter || '',
    tgLink: p.tgLink || '',
    ask: p.ask || '',
    grant: {
      type: g.type || 'none',
      months: g.months || [],
      bookSlugs: g.bookSlugs || [],
      packageSlug: g.packageSlug || null,
      deposit: g.deposit === undefined ? null : g.deposit,
    },
    term: {
      mode: (p.term || {}).mode || 'forever',
      date: (p.term || {}).date || null,
      n: (p.term || {}).n || null,
    },
    accessOnFirstPayment: Boolean(p.accessOnFirstPayment),
    materialsForever: Boolean(p.materialsForever),
    chatForever: Boolean(p.chatForever),
    tier2: Boolean(p.tier2),
    sellSeparately: Boolean(p.sellSeparately),
    appleProductId: p.appleProductId || '',
    googleProductId: p.googleProductId || '',
    grantText: grantText(p, ctx),
    termText: termText(p),
    warnings: productWarnings(p, ctx),
    payUrl: `https://pay.chitatel.app/${p.slug}`,
    updatedAt: p.updatedAt || null,
  };
}

async function loadProduct(id) {
  const p = await CrmProduct.findById(id).lean();
  if (!p) {throw bad('Продукт не найден', 404);}
  return p;
}

async function getProduct(id) {
  const [p, ctx] = await Promise.all([loadProduct(id), catalogCtx()]);
  return productCard(p, ctx);
}

/* ------------------------------------------------------------------ *
 *                         СОЗДАНИЕ И ПРАВКА                           *
 * ------------------------------------------------------------------ */

const trimOrNull = (v) => {
  const s = v === null || v === undefined ? '' : String(v).trim();
  return s || null;
};

/** t.me/+abc → https://t.me/+abc; пусто → null; не Telegram — ошибка. */
function normTgLink(v) {
  const s = trimOrNull(v);
  if (!s) {return null;}
  const withProto = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  let u;
  try {
    u = new URL(withProto);
  } catch (e) {
    throw bad('Ссылка на канал: не похоже на адрес Telegram');
  }
  if (!['t.me', 'telegram.me'].includes(u.hostname.toLowerCase())) {
    throw bad('Ссылка на канал должна вести на t.me');
  }
  return `https://t.me${u.pathname}`;
}

/**
 * Привести тело формы к полям CrmProduct и проверить связность.
 * input — уже прошедшее zod-схему тело; ctx — catalogCtx().
 * Возвращает объект для $set.
 */
function normalizeInput(input, ctx) {
  const out = {};
  if (input.name !== undefined) {out.name = String(input.name).trim();}
  if (input.slug !== undefined) {
    const slug = String(input.slug).trim().toLowerCase();
    if (!SLUG_RX.test(slug)) {
      throw bad('Адрес страницы: латиница, цифры и дефис, 1–80 знаков, без дефиса в начале и конце');
    }
    out.slug = slug;
  }
  ['cat', 'cur'].forEach((k) => {
    if (input[k] !== undefined) {out[k] = input[k];}
  });
  if (input.price !== undefined) {out.price = input.price === null ? null : Math.round(Number(input.price) * 100) / 100;}
  if (input.altPrices !== undefined) {
    const a = input.altPrices || {};
    out.altPrices = {};
    ALT_CURS.forEach((c) => {
      const v = a[c];
      if (v === undefined || v === null || v === '') {out.altPrices[c] = null; return;}
      const n = Math.round(Number(v) * 100) / 100;
      if (!Number.isFinite(n) || n <= 0) {throw bad(`Цена в ${c}: число больше нуля или пусто`);}
      out.altPrices[c] = n;
    });
  }
  ['desc', 'letter', 'ask'].forEach((k) => {
    if (input[k] !== undefined) {out[k] = String(input[k] || '').trim();}
  });
  if (input.tgLink !== undefined) {out.tgLink = normTgLink(input.tgLink);}
  ['active', 'accessOnFirstPayment', 'materialsForever', 'chatForever', 'tier2', 'sellSeparately'].forEach((k) => {
    if (input[k] !== undefined) {out[k] = Boolean(input[k]);}
  });
  ['appleProductId', 'googleProductId'].forEach((k) => {
    if (input[k] !== undefined) {out[k] = trimOrNull(input[k]);}
  });

  if (input.grant !== undefined) {
    const g = input.grant || {};
    const type = g.type || 'none';
    const grant = { type, months: [], bookSlugs: [], packageSlug: null, deposit: null };
    if (type === 'months') {
      const keys = [...new Set((g.months || []).map(normalizeMonthKey))];
      if (!keys.length || keys.some((k) => !k)) {throw bad('Месяцы клуба: формат ГГГГ-М, хотя бы один');}
      grant.months = keys.sort((a, b) => {
        const x = parseMonthKey(a);
        const y = parseMonthKey(b);
        return x.year * 12 + x.month - (y.year * 12 + y.month);
      });
    }
    if (type === 'book') {
      const slugs = [...new Set((g.bookSlugs || []).map((s) => String(s).trim()).filter(Boolean))];
      if (!slugs.length) {throw bad('Выберите хотя бы один разбор');}
      const missing = slugs.filter((s) => !ctx.books.has(s));
      if (missing.length) {throw bad(`Нет в приложении: ${missing.join(', ')}`);}
      grant.bookSlugs = slugs;
    }
    if (type === 'pack') {
      const slug = trimOrNull(g.packageSlug);
      if (!slug) {throw bad('Выберите пакет');}
      if (!ctx.packages.has(slug)) {throw bad(`Пакет «${slug}» не найден в приложении`);}
      grant.packageSlug = slug;
    }
    if (type === 'deposit' && g.deposit !== null && g.deposit !== undefined && g.deposit !== '') {
      const d = Number(g.deposit);
      if (!Number.isFinite(d) || d <= 0) {throw bad('Сумма на баланс должна быть больше нуля');}
      grant.deposit = Math.round(d * 100) / 100;
    }
    out.grant = grant;
  }

  if (input.term !== undefined) {
    const t = input.term || {};
    const mode = t.mode || 'forever';
    const term = { mode, date: null, n: null };
    if (mode === 'date') {
      const d = t.date ? new Date(t.date) : null;
      if (!d || Number.isNaN(d.getTime())) {throw bad('Срок: укажите дату');}
      // До конца выбранного дня по Москве (15.12.2026; было по UTC).
      term.date = untilEndOfMskDay(typeof t.date === 'string' ? t.date.slice(0, 10) : mskYmd(d));
    }
    if (mode === 'months') {
      const n = Number(t.n);
      if (!Number.isInteger(n) || n < 1 || n > 60) {throw bad('Срок: от 1 до 60 месяцев');}
      term.n = n;
    }
    out.term = term;
  }
  return out;
}

/** Цена: деньги в BYN/USD… или null («по договорённости» / любая сумма). */
function checkConsistency(doc) {
  if (!doc.name) {throw bad('Укажите название');}
  if (!doc.slug) {throw bad('Укажите адрес страницы');}
  if (doc.price !== null && doc.price !== undefined && (!Number.isFinite(doc.price) || doc.price < 0)) {
    throw bad('Цена не может быть отрицательной');
  }
  if (doc.grant && doc.grant.type === 'deposit' && doc.cur !== 'BYN') {
    throw bad('Баланс ведётся только в BYN');
  }
}

async function ensureSlugFree(slug, exceptId) {
  const q = { slug };
  if (exceptId) {q._id = { $ne: exceptId };}
  const taken = await CrmProduct.findOne(q).select('_id name').lean();
  if (taken) {throw bad(`Адрес pay.chitatel.app/${slug} уже занят продуктом «${taken.name}»`, 409);}
}

const dupKey = (err) => err && (err.code === 11000 || err.code === 11001);

async function createProduct(input) {
  const ctx = await catalogCtx();
  const data = {
    cat: 'content',
    cur: 'BYN',
    price: null,
    active: true,
    grant: { type: 'none' },
    term: { mode: 'forever' },
    ...normalizeInput(input, ctx),
  };
  checkConsistency(data);
  await ensureSlugFree(data.slug);
  try {
    const doc = await CrmProduct.create(data);
    return productCard(doc.toObject ? doc.toObject() : doc, ctx);
  } catch (err) {
    if (dupKey(err)) {throw bad(`Адрес pay.chitatel.app/${data.slug} уже занят`, 409);}
    throw err;
  }
}

async function updateProduct(id, input) {
  const [before, ctx] = await Promise.all([loadProduct(id), catalogCtx()]);
  const patch = normalizeInput(input, ctx);
  const merged = { ...before, ...patch };
  checkConsistency(merged);
  if (patch.slug && patch.slug !== before.slug) {await ensureSlugFree(patch.slug, before._id);}
  try {
    const after = await CrmProduct.findByIdAndUpdate(id, { $set: patch }, { new: true }).lean();
    return { before, card: productCard(after, ctx) };
  } catch (err) {
    if (dupKey(err)) {throw bad(`Адрес pay.chitatel.app/${patch.slug} уже занят`, 409);}
    throw err;
  }
}

async function setArchived(id, archived) {
  const before = await loadProduct(id);
  const $set = archived ? { active: false, archivedAt: new Date() } : { active: true, archivedAt: null };
  const after = await CrmProduct.findByIdAndUpdate(id, { $set }, { new: true }).lean();
  return { before, card: productCard(after, await catalogCtx()) };
}

/* ------------------------------------------------------------------ *
 *                  «РАЗБОРЫ МЕСЯЦЕВ КЛУБА» И МЕТА                     *
 * ------------------------------------------------------------------ */

const slugFromBook = (bookSlug) =>
  `razbor-${String(bookSlug).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`.slice(0, 80);

/** Книги прошедших и текущего месяцев клуба + продаётся ли разбор отдельно. */
async function clubMonthsBlock(now = new Date()) {
  const cur = currentMonthPair(now);
  const curIdx = cur.year * 12 + cur.month;
  const clubs = await ClubMonth.find({ year: { $gte: cur.year - 1 } })
    .select('year month bookId')
    .populate('bookId', 'title bookSlug appleProductId')
    .sort({ year: -1, month: -1 })
    .limit(8)
    .lean();
  const products = await CrmProduct.find({ 'grant.type': 'book', archivedAt: null })
    .select('_id name price cur grant.bookSlugs active')
    .lean();
  return clubs
    .filter((c) => c.year * 12 + c.month <= curIdx)
    .map((c) => {
      const b = c.bookId || null;
      const slug = b && b.bookSlug;
      const sell = slug
        ? products.find((p) => (p.grant.bookSlugs || []).length === 1 && p.grant.bookSlugs[0] === slug)
        : null;
      const isCurrent = c.year * 12 + c.month === curIdx;
      return {
        id: String(c._id),
        key: `${c.year}-${c.month}`,
        month: `${MONTHS_FULL[c.month - 1]} ${c.year}`,
        book: b ? b.title : 'Разбор не привязан',
        bookSlug: slug || null,
        current: isCurrent,
        selling: sell ? { id: String(sell._id), price: sell.price, cur: sell.cur, active: sell.active } : null,
        canSell: !isCurrent && Boolean(slug) && !sell,
      };
    });
}

/** GET /products/meta — справочники для формы и блок месяцев клуба. */
async function productsMeta() {
  const ctx = await catalogCtx();
  const books = [...ctx.books.values()]
    .map((b) => ({ slug: b.bookSlug, title: b.title, author: b.author || '', inStore: Boolean(b.appleProductId), appleProductId: b.appleProductId || null }))
    .sort((a, b) => a.title.localeCompare(b.title, 'ru'));
  const packages = [...ctx.packages.values()]
    .map((p) => ({ slug: p.packageSlug, title: p.title, inStore: Boolean(p.appleProductId), appleProductId: p.appleProductId || null, books: p.bookSlugs || [] }))
    .sort((a, b) => a.title.localeCompare(b.title, 'ru'));
  return {
    books,
    packages,
    clubMonths: await clubMonthsBlock(),
    cats: Object.entries(CAT_LABEL).map(([v, label]) => ({ v, label })),
    currencies: CrmProduct.CURRENCIES,
  };
}

/** POST /products/sell-month { clubMonthId, price } — продукт-разбор книги прошедшего месяца. */
async function sellMonth({ clubMonthId, price }) {
  const club = await ClubMonth.findById(clubMonthId)
    .select('year month bookId')
    .populate('bookId', 'title bookSlug appleProductId')
    .lean();
  if (!club) {throw bad('Месяц клуба не найден', 404);}
  const cur = currentMonthPair();
  if (club.year * 12 + club.month >= cur.year * 12 + cur.month) {
    throw bad('Разбор текущего или будущего месяца продавать отдельно нельзя — только после окончания месяца');
  }
  const b = club.bookId;
  if (!b || !b.bookSlug) {throw bad('К месяцу не привязан разбор');}
  const existing = await CrmProduct.findOne({ 'grant.type': 'book', 'grant.bookSlugs': [b.bookSlug], archivedAt: null })
    .select('_id')
    .lean();
  if (existing) {throw bad('Этот разбор уже продаётся отдельно', 409);}
  let slug = slugFromBook(b.bookSlug);
  if (await CrmProduct.findOne({ slug }).select('_id').lean()) {slug = `${slug}-${club.year}-${club.month}`.slice(0, 80);}
  return createProduct({
    name: `Разбор «${b.title}»`,
    slug,
    cat: 'content',
    price: price === undefined || price === null ? 140 : price,
    cur: 'BYN',
    grant: { type: 'book', bookSlugs: [b.bookSlug] },
    term: { mode: 'forever' },
    sellSeparately: true,
    desc: 'Разбор книги месяца клуба\nДоступ навсегда в приложении ЧИТАТЕЛЬ',
    appleProductId: b.appleProductId || null,
    googleProductId: b.appleProductId || null,
    ask: b.appleProductId ? '' : 'Завести продукт в App Store и Google Play',
  });
}

module.exports = {
  CHIPS,
  CAT_LABEL,
  grantText,
  termText,
  storesText,
  productWarnings,
  productRow,
  passChip,
  normTgLink,
  normalizeInput,
  checkConsistency,
  slugFromBook,
  currentMonthPair,
  catalogCtx,
  listProducts,
  getProduct,
  createProduct,
  updateProduct,
  setArchived,
  productsMeta,
  clubMonthsBlock,
  sellMonth,
};
