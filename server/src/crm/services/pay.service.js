const crypto = require('crypto');
const mongoose = require('mongoose');
const CrmProduct = require('../models/CrmProduct');
const CrmOrder = require('../models/CrmOrder');
const CrmClient = require('../models/CrmClient');
const CrmCounter = require('../models/CrmCounter');
const CrmEvent = require('../models/CrmEvent');
const User = require('../../models/User');
const logger = require('../../config/logger');
const { AppError } = require('../../middleware/error');
const access = require('./access.service');
const {
  checkPromo, takePromo, releasePromo, debitBalance, creditBalance, computeStatus, leftOf,
} = require('./order-actions.service');
const balanceAuth = require('./pay-balance.service');
const { grantText, catalogCtx } = require('./products.service');
const providers = require('./pay-providers');
const { mskDayEnd, mskYmd } = require('../../utils/msk');
const certificates = require('./certificate.service');

/**
 * Страницы оплаты pay.chitatel.app (CRM-PLAN E3, 01.12.2026).
 *
 *   pay.chitatel.app/<slug>          — продукт: цена, промокод, почта, подарок, способ;
 *   pay.chitatel.app/o/<num>?k=<key> — счёт, который выставил менеджер.
 *
 * Оплата создаёт заказ «Не оплачен» (источник «Сайт») и передаёт его
 * провайдеру (pay-providers.js). Пока ни один способ не подключён, заказ не
 * создаётся: страница пишет, что оплата откроется позже. Перевод на карту (E7):
 * заказ «Не оплачен», реквизиты на странице и письмом, платёж проводит менеджер.
 *
 * L9: на странице — ссылки на оферту и политику, контакты ИП, галочка
 * «согласна получать письма» (не отмечена заранее) → CrmClient.marketingOptIn.
 *
 * E5 (10.12.2026): оплата с баланса. Остаток виден и тратится только после
 * кода из письма (L7, pay-balance.service). Хватает баланса — заказ сразу
 * «Оплачен» и доступ открыт; не хватает — с баланса списывается всё, что
 * есть, остаток — выбранным способом (карта/перевод). Только BYN; пополнение
 * баланса и клубную карту с баланса не оплатить.
 *
 * E6 (30.12.2026): цены как на сайте Анны — у продукта кроме цены в его
 * валюте фиксированные цены в RUB и USD (altPrices) для lava.top. У каждого
 * способа на странице — варианты оплаты prices [{ cur, price }]: bePaid и
 * перевод — цена продукта, lava — цена в валюте продукта, если lava её берёт,
 * и altPrices. Клиентка выбирает способ и валюту (body.cur); заказ создаётся
 * в выбранной валюте. Промокод суммой — только в валюте продукта.
 */

const bad = (message, status = 400) => new AppError('VALIDATION_ERROR', message, status);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const EMAIL_RX = /^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,}$/;
const TOPUP_MIN = 10;
const TOPUP_MAX = 10000;
const DEADLINE_DAYS = 1;

// Реквизиты ИП и документы — с annabusel.org (подвал) и bebusel.info, 01.12.2026.
const LEGAL = Object.freeze({
  seller: 'Индивидуальный предприниматель Бусел А.В., УНП 693311243',
  phone: '+375 33 620 56 52',
  email: 'bebusel@bk.ru',
  offerUrl: 'https://bebusel.info/oferta',
  privacyUrl: 'https://bebusel.info/politika',
  managerUrl: 'https://t.me/manager_bookclub',
});

const normEmail = (v) => String(v || '').trim().toLowerCase();
const descLines = (d) => String(d || '').split('\n').map((s) => s.trim()).filter(Boolean);

const isTopup = (p) => (p.grant || {}).type === 'deposit' && (p.price === null || p.price === undefined);
const isDeposit = (p) => Boolean(p) && (p.grant || {}).type === 'deposit';
/** С баланса: только BYN и не пополнение/клубная карта. */
const balanceAllowed = (p, cur) => (cur || 'BYN') === 'BYN' && !isDeposit(p);
const sellable = (p) => isTopup(p) || (p.price !== null && p.price !== undefined && p.price > 0);

async function loadOnSale(slug) {
  const s = String(slug || '').trim().toLowerCase();
  if (!/^[a-z0-9-]{1,80}$/.test(s)) {throw bad('Страница не найдена', 404);}
  const p = await CrmProduct.findOne({ slug: s, active: true, archivedAt: null }).lean();
  if (!p) {throw bad('Страница не найдена', 404);}
  return p;
}

/** Цены продукта, которыми можно платить: { BYN: 140, RUB: 2800, USD: 34 }. */
function pricesOf(p) {
  const out = {};
  if (isTopup(p)) {return out;}
  if (sellable(p)) {out[p.cur || 'BYN'] = round2(p.price);}
  const a = p.altPrices || {};
  ['RUB', 'USD'].forEach((c) => {
    if (a[c] > 0 && out[c] === undefined) {out[c] = round2(a[c]);}
  });
  return out;
}

/**
 * Способы для страницы продукта: у каждого prices [{ cur, price }] — в каких
 * валютах им можно заплатить. lava — только альтернативные цены и валюта
 * продукта, если lava её берёт; остальные — цена продукта.
 */
function methodsFor(p, methods) {
  const base = isTopup(p) ? 'BYN' : p.cur || 'BYN';
  const all = pricesOf(p);
  return methods.map((m) => {
    let curs;
    if (m.id === 'lava') {curs = Object.keys(all).filter((c) => (m.curs || []).includes(c));}
    else {curs = [base].filter((c) => !m.curs || m.curs.includes(c));}
    const prices = curs.map((c) => ({ cur: c, price: all[c] !== undefined ? all[c] : null }));
    return { id: m.id, label: m.label, via: m.via, prices };
  }).filter((m) => m.prices.length > 0);
}

const giftAllowed = (p) => p.cat === 'club' && (p.grant || {}).type !== 'deposit';
const GIFT_MAX_DAYS = 366;

/**
 * E10: поля подарка со страницы → { name, from, fromName, wish, design, deliverAt }.
 * deliverAt — ISO дата-время; в прошлом или в ближайшие 2 минуты — «сразу» (null).
 */
function giftDetails(body, buyerName, now) {
  const g = body || {};
  const name = String(g.name || '').trim().slice(0, 60);
  if (!name) {throw bad('Впишите имя получательницы — оно будет на сертификате');}
  const from = certificates.RELATIONS[g.from] ? g.from : 'friend';
  const fromName = String(g.fromName || buyerName || '').trim().slice(0, 60);
  if (!fromName) {throw bad('Впишите ваше имя — оно будет на сертификате');}
  const wish = String(g.wish || '').trim().replace(/\s+/g, ' ').slice(0, 200) || null;
  const allowed = certificates.designsFor(now);
  const design = allowed.includes(Number(g.design)) ? Number(g.design) : allowed[0];
  let deliverAt = null;
  if (g.deliverAt) {
    const d = new Date(g.deliverAt);
    if (Number.isNaN(d.getTime())) {throw bad('Проверьте дату доставки подарка');}
    if (d.getTime() > now.getTime() + GIFT_MAX_DAYS * 864e5) {throw bad('Дата доставки — не позже чем через год');}
    if (d.getTime() > now.getTime() + 120e3) {deliverAt = d;}
  }
  return { name, from, fromName, wish, design, deliverAt };
}

/** То, что видит клиентка. Никаких ID сторов, писем и внутренних заметок. */
function publicView(p, ctx, methods = []) {
  return {
    slug: p.slug,
    name: p.name,
    desc: descLines(p.desc),
    grant: grantText(p, ctx),
    price: p.price,
    cur: p.cur,
    topup: isTopup(p) ? { min: TOPUP_MIN, max: TOPUP_MAX, cur: 'BYN' } : null,
    sellable: sellable(p),
    // E10 (Гульнара 23.12): дарят только участие в клубе — с сертификатом.
    giftAllowed: giftAllowed(p),
    gift: giftAllowed(p) ? { designs: certificates.designsFor(new Date()), relations: Object.keys(certificates.RELATIONS) } : null,
    inApp: !['none', 'tier2', 'deposit'].includes((p.grant || {}).type),
    balanceAllowed: balanceAllowed(p, isTopup(p) ? 'BYN' : p.cur),
    methods: methodsFor(p, methods),
    legal: LEGAL,
  };
}

/** GET /api/pay/:slug */
async function pageData(slug) {
  const [p, ctx] = await Promise.all([loadOnSale(slug), catalogCtx()]);
  return publicView(p, ctx, await providers.availableMethods());
}

/** Цена заказа: в валюте продукта или (E6) в выбранной валюте из altPrices. */
function priceFor(p, amount, wantCur = null) {
  if (isTopup(p)) {
    if (wantCur && wantCur !== 'BYN') {throw bad('Пополнение баланса — только в BYN');}
    const a = round2(amount);
    if (!(a >= TOPUP_MIN && a <= TOPUP_MAX)) {throw bad(`Сумма пополнения — от ${TOPUP_MIN} до ${TOPUP_MAX} BYN`);}
    return { price: a, cur: 'BYN' };
  }
  const base = p.cur || 'BYN';
  if (wantCur && wantCur !== base) {
    const alt = pricesOf(p)[wantCur];
    if (!(alt > 0)) {throw bad(`Цены в ${wantCur} у этого продукта нет`);}
    return { price: alt, cur: wantCur };
  }
  if (!sellable(p)) {throw bad('Стоимость по договорённости — напишите менеджеру');}
  return { price: round2(p.price), cur: base };
}

/** Промокод суммой задан в валюте продукта — в другой валюте не действует. */
async function promoFor(code, p, price, cur) {
  const r = await checkPromo(code, p, price);
  if (r.promo.type !== '%' && cur !== (p.cur || 'BYN')) {
    throw bad(`Этот промокод действует при оплате в ${p.cur || 'BYN'}`);
  }
  return r;
}

/** POST /api/pay/quote { slug, code, amount, cur } → { price, discount, total, cur, code } */
async function quote({ slug, code, amount, cur: wantCur }) {
  const p = await loadOnSale(slug);
  const { price, cur } = priceFor(p, amount, wantCur || null);
  if (!code) {return { price, discount: 0, total: price, cur, code: null };}
  if (isTopup(p)) {throw bad('Промокод не действует на пополнение баланса');}
  const r = await promoFor(code, p, price, cur);
  return { price, discount: r.discount, total: round2(price - r.discount), cur, code: r.code };
}

async function logEvent(clientId, order, text, type = 'order') {
  try {
    await CrmEvent.create({ clientId, orderId: order ? order._id : null, who: 'Сайт', text, type });
  } catch (err) {
    logger.warn('CRM event не записан', { message: err.message });
  }
}

/** Клиентка по почте: найти (с учётом объединённых) или завести с источником «Сайт». */
async function clientForEmail(email, name) {
  let client = await CrmClient.findOne({ mergedInto: null, $or: [{ 'emails.email': email }, { primaryEmail: email }] });
  if (!client) {
    client = await CrmClient.create({ name: name || '', emails: [{ email, source: 'site' }], primaryEmail: email });
    await logEvent(client._id, null, 'Клиентка заведена со страницы оплаты', 'edit');
  } else if (name && !client.name) {
    client.name = name;
    await client.save();
  }
  // Связь с аккаунтом приложения по той же почте (B5), если свободна.
  if (!client.appUserId) {
    const user = await User.findOne({ email, isDeleted: { $ne: true } }).select('_id email');
    if (user) {
      const other = await CrmClient.findOne({ appUserId: user._id, _id: { $ne: client._id } }).select('_id').lean();
      if (!other) {await access.attachClient(client, user, { who: 'Сайт', how: 'по почте на странице оплаты' });}
    }
  }
  return client;
}

/**
 * POST /api/pay/checkout
 * body: { slug, email, name, amount, promoCode, method, consent,
 *         gift: { email, name, from, fromName, wish, design, deliverAt } }
 * → { orderNum, next }
 */
async function checkout(body, now = new Date()) {
  const p = await loadOnSale(body.slug);
  const email = normEmail(body.email);
  if (!EMAIL_RX.test(email)) {throw bad('Проверьте почту');}
  const method = String(body.method || '');
  const useBalance = Boolean(body.useBalance);
  const { price, cur } = priceFor(p, body.amount, body.cur || null);
  const methodOk = methodsFor(p, await providers.availableMethods())
    .some((m) => m.id === method && m.prices.some((x) => x.cur === cur));
  if (!methodOk && !useBalance) {
    throw bad(method && (await providers.availableMethods()).some((m) => m.id === method)
      ? `Этим способом нельзя оплатить в ${cur}, выберите другой` : NO_METHOD);
  }
  if (useBalance) {
    if (!balanceAllowed(p, cur)) {throw bad(isDeposit(p) ? 'Пополнение баланса нельзя оплатить с баланса' : 'С баланса можно оплатить только в BYN');}
    if (balanceAuth.emailFromToken(body.balanceToken) !== email) {throw bad(CODE_AGAIN);}
  }

  let promo = null;
  if (body.promoCode) {
    if (isTopup(p)) {throw bad('Промокод не действует на пополнение баланса');}
    promo = await promoFor(body.promoCode, p, price, cur);
  }
  const discount = promo ? promo.discount : 0;
  if (!(price - discount > 0)) {throw bad('Сумма к оплате должна быть больше нуля');}

  const name = String(body.name || '').trim().slice(0, 120);
  let giftEmail = null;
  let giftExtra = null;
  if (body.gift && body.gift.email) {
    if ((p.grant || {}).type === 'deposit') {throw bad('Пополнение баланса нельзя подарить');}
    if (!giftAllowed(p)) {throw bad('Подарить можно участие в клубе');}
    giftEmail = normEmail(body.gift.email);
    if (!EMAIL_RX.test(giftEmail)) {throw bad('Проверьте почту получательницы');}
    if (giftEmail === email) {throw bad('Почта получательницы совпадает с вашей');}
    giftExtra = giftDetails(body.gift, name, now);
  }

  const client = await clientForEmail(email, name);
  const total = round2(price - discount);
  const fromBalance = useBalance ? balancePart(client, total, methodOk) : 0;
  if (body.consent) {
    client.marketingOptIn = now;
    client.marketingOptOut = null;
    await client.save();
  }
  let gift = { name: null, email: null, recipientClientId: null };
  if (giftEmail) {
    const recipient = await clientForEmail(giftEmail, giftExtra.name);
    gift = { ...giftExtra, email: giftEmail, recipientClientId: recipient._id, deliveredAt: null };
  }

  if (promo) {await takePromo(promo.promo);}
  const num = await CrmCounter.nextOrderNum();
  const orderId = new mongoose.Types.ObjectId();
  const history = [{ at: now, who: 'Сайт', text: `Заказ со страницы оплаты pay.chitatel.app/${p.slug}` }];
  if (promo) {history.push({ at: now, who: 'Сайт', text: `Применён промокод ${promo.code} (−${discount} ${cur})` });}
  if (gift.email) {
    const when = gift.deliverAt ? `доступ и письмо с сертификатом — ${new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(gift.deliverAt)} (МСК)` : 'доступ и письмо с сертификатом — сразу после оплаты';
    history.push({ at: now, who: 'Сайт', text: `Подарок для ${gift.name} (${gift.email}): ${when}` });
  }
  const payments = [];
  if (fromBalance > 0) {
    try {
      await debitBalance(client._id, fromBalance, { orderId, reason: `Оплата заказа №${num} на странице оплаты`, member: null });
    } catch (err) {
      if (promo) {await releasePromo(promo.code);}
      throw err;
    }
    payments.push(balancePayment(fromBalance, now));
    history.push({ at: now, who: 'Сайт', text: `Оплачено с баланса ${fromBalance} BYN (почта подтверждена кодом из письма)` });
  }
  let order;
  try {
    const doc = {
      _id: orderId,
      num,
      clientId: client._id,
      productId: p._id,
      price,
      cur,
      discount,
      promoCode: promo ? promo.code : null,
      status: 'new',
      source: 'site',
      managerId: null,
      // До конца дня по Москве (15.12.2026).
      deadline: mskDayEnd(mskYmd(new Date(now.getTime() + DEADLINE_DAYS * 864e5))),
      gift,
      payToken: crypto.randomBytes(18).toString('base64url'),
      payments,
      history,
    };
    doc.status = computeStatus(doc);
    order = await CrmOrder.create(doc);
  } catch (err) {
    if (fromBalance > 0) {
      await creditBalance(client._id, fromBalance, { orderId, reason: `Отмена заказа №${num}`, member: null });
    }
    if (promo) {await releasePromo(promo.code);}
    throw err;
  }
  await logEvent(client._id, order, `Заказ №${num} со страницы оплаты: ${p.name}, ${total} ${cur}`
    + (fromBalance > 0 ? `, с баланса ${fromBalance} BYN` : ''));

  const next = await finishPayment(order, { method, fromBalance, product: p, client, now });
  return { orderNum: num, next };
}

/* ------------------------------------------------------------------ *
 *                     ОПЛАТА С БАЛАНСА (E5, L7)                       *
 * ------------------------------------------------------------------ */

const NO_METHOD = 'Оплата на этой странице откроется в ближайшие дни. Пока напишите менеджеру — поможем оплатить.';
const CODE_AGAIN = 'Подтвердите почту кодом из письма ещё раз';

const balancePayment = (amount, at) => ({
  _id: new mongoose.Types.ObjectId(),
  amount,
  cur: 'BYN',
  method: 'balance',
  at,
  pending: false,
  account: null,
  note: 'Страница оплаты',
  extId: null,
  by: null,
});

/**
 * Сколько списать с баланса: всё, что нужно, или всё, что есть. Если
 * баланса не хватает, остаток платится способом со страницы — без него
 * списание не начинаем.
 */
function balancePart(client, need, methodOk) {
  const have = round2(client && client.balance);
  if (!(have > 0)) {throw bad('На балансе нет средств');}
  const part = round2(Math.min(have, need));
  if (part < need && !methodOk) {
    throw bad(`На балансе ${have} BYN, не хватает ${round2(need - part)} BYN. ${NO_METHOD}`);
  }
  return part;
}

/**
 * После записи платежа с баланса: всё оплачено — открыть доступ; иначе —
 * начать оплату остатка у провайдера (он берёт leftOf(order)). Провайдер не
 * ответил — вернуть списанное на баланс, заказ снова «Не оплачен».
 */
async function finishPayment(order, { method, fromBalance, product, client, now }) {
  if (order.status === 'paid') {
    await access.applyOrder(order, { who: 'Сайт' });
    return { type: 'paid', text: `Оплачено с баланса: ${fromBalance} BYN. Доступ открыт, письмо придёт на почту.` };
  }
  let next;
  try {
    next = await providers.startPayment(order, method, { product, client, left: leftOf(order) });
  } catch (err) {
    if (fromBalance > 0) {
      const pay = (order.payments || []).find((x) => x.method === 'balance' && x.note === 'Страница оплаты' && round2(x.amount) === fromBalance);
      if (pay) {order.payments.splice(order.payments.indexOf(pay), 1);}
      order.status = computeStatus(order);
      order.history.push({ at: now, who: 'Сайт', text: `Оплата с баланса отменена: оплата остатка не началась. ${fromBalance} BYN вернулись на баланс` });
      await order.save();
      await creditBalance(order.clientId, fromBalance, { orderId: order._id, reason: `Возврат на баланс: заказ №${order.num} не оплачен`, member: null });
    }
    throw err;
  }
  // Рассрочка с доступом после первого платежа — откроется уже сейчас.
  if (fromBalance > 0) {await access.applyOrder(order, { who: 'Сайт' });}
  return next;
}

/** Куда слать код: почта со страницы или почта клиентки счёта. */
async function codeEmail({ email, num, k }) {
  if (num !== undefined && num !== null) {
    const order = await loadInvoice(num, k);
    const client = await CrmClient.findById(order.clientId).select('primaryEmail').lean();
    if (!client || !client.primaryEmail) {throw bad('У этого счёта нет почты. Напишите менеджеру');}
    return client.primaryEmail;
  }
  const e = normEmail(email);
  if (!EMAIL_RX.test(e)) {throw bad('Проверьте почту');}
  return e;
}

/** POST /api/pay/balance/code { email } | { num, k } → { sent, to, ttlMin } */
async function requestBalanceCode(body) {
  return balanceAuth.requestCode(await codeEmail(body));
}

/** POST /api/pay/balance/verify { email | num,k, code } → { balanceToken, balance } */
async function verifyBalanceCode(body) {
  return balanceAuth.verifyCode(await codeEmail(body), body.code);
}

/* ------------------------------------------------------------------ *
 *                       СЧЁТ МЕНЕДЖЕРА /o/<num>                       *
 * ------------------------------------------------------------------ */

const PAYABLE = ['new', 'partial'];

async function loadInvoice(num, key) {
  const n = parseInt(num, 10);
  const k = String(key || '');
  if (!Number.isInteger(n) || n <= 0 || k.length < 16) {throw bad('Счёт не найден', 404);}
  const order = await CrmOrder.findOne({ num: n, payToken: k });
  if (!order) {throw bad('Счёт не найден', 404);}
  return order;
}

const paidOf = (o) => round2((o.payments || []).filter((x) => !x.pending).reduce((s, x) => s + x.amount, 0));

/** GET /api/pay/o/:num?k= */
async function invoiceData(num, key) {
  const order = await loadInvoice(num, key);
  const p = order.productId ? await CrmProduct.findById(order.productId).lean() : null;
  const ctx = await catalogCtx();
  const total = round2(order.price - (order.discount || 0));
  const left = round2(total - paidOf(order));
  const state = order.status === 'paid' || order.status === 'free' ? 'paid'
    : PAYABLE.includes(order.status) ? 'open' : 'closed';
  return {
    num: order.num,
    name: p ? p.name : order.productTitle || 'Заказ',
    desc: p ? descLines(p.desc) : [],
    grant: p ? grantText(p, ctx) : '',
    total,
    left,
    cur: order.cur,
    state,
    deadline: order.deadline,
    balanceAllowed: balanceAllowed(p, order.cur),
    methods: state === 'open'
      ? (await providers.availableMethods(order.cur)).map((m) => ({ id: m.id, label: m.label, via: m.via, prices: [{ cur: order.cur, price: left }] }))
      : [],
    legal: LEGAL,
  };
}

/** POST /api/pay/o/:num { k, method, useBalance, balanceToken } → { orderNum, next } */
async function payInvoice(num, { k, method, useBalance, balanceToken }, now = new Date()) {
  const order = await loadInvoice(num, k);
  if (!PAYABLE.includes(order.status)) {throw bad('Этот счёт уже оплачен или закрыт', 409);}
  const methodOk = (await providers.availableMethods(order.cur)).some((m) => m.id === method);
  if (!methodOk && !useBalance) {throw bad(NO_METHOD);}
  const p = order.productId ? await CrmProduct.findById(order.productId).lean() : null;
  const client = await CrmClient.findById(order.clientId);
  if (!useBalance) {
    const next = await providers.startPayment(order, method, { product: p, client, left: leftOf(order) });
    return { orderNum: order.num, next };
  }

  if (!balanceAllowed(p, order.cur)) {throw bad(isDeposit(p) ? 'Пополнение баланса нельзя оплатить с баланса' : 'С баланса можно оплатить только счёт в BYN');}
  const email = balanceAuth.emailFromToken(balanceToken);
  const own = client ? [client.primaryEmail, ...(client.emails || []).map((x) => x.email)].map(normEmail) : [];
  if (!email || !own.includes(email)) {throw bad(CODE_AGAIN);}
  const left = leftOf(order);
  if (!(left > 0)) {throw bad('Вся сумма уже внесена, перевод ждёт подтверждения', 409);}
  const fromBalance = balancePart(client, left, methodOk);

  await debitBalance(client._id, fromBalance, { orderId: order._id, reason: `Оплата заказа №${order.num} на странице оплаты`, member: null });
  order.payments.push(balancePayment(fromBalance, now));
  order.history.push({ at: now, who: 'Сайт', text: `Оплачено с баланса ${fromBalance} BYN (почта подтверждена кодом из письма)` });
  order.status = computeStatus(order);
  try {
    await order.save();
  } catch (err) {
    await creditBalance(client._id, fromBalance, { orderId: order._id, reason: `Отмена оплаты заказа №${order.num}`, member: null });
    throw err;
  }
  await logEvent(client._id, order, `Заказ №${order.num}: оплачено с баланса ${fromBalance} BYN на странице оплаты`, 'balance');
  const next = await finishPayment(order, { method, fromBalance, product: p, client, now });
  return { orderNum: order.num, next };
}

/** Для CRM: ссылка на оплату заказа (создаёт ключ, если его ещё нет). */
async function payLinkFor(order) {
  if (!order.payToken) {
    order.payToken = crypto.randomBytes(18).toString('base64url');
    await order.save();
  }
  return `https://pay.chitatel.app/o/${order.num}?k=${order.payToken}`;
}

module.exports = {
  LEGAL,
  TOPUP_MIN,
  isTopup,
  sellable,
  pricesOf,
  methodsFor,
  publicView,
  giftDetails,
  pageData,
  quote,
  checkout,
  invoiceData,
  payInvoice,
  payLinkFor,
  requestBalanceCode,
  verifyBalanceCode,
};
