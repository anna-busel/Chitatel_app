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
const { checkPromo, takePromo, releasePromo } = require('./order-actions.service');
const { grantText, catalogCtx } = require('./products.service');
const providers = require('./pay-providers');

/**
 * Страницы оплаты pay.chitatel.app (CRM-PLAN E3, 01.12.2026).
 *
 *   pay.chitatel.app/<slug>          — продукт: цена, промокод, почта, подарок, способ;
 *   pay.chitatel.app/o/<num>?k=<key> — счёт, который выставил менеджер.
 *
 * Оплата создаёт заказ «Не оплачен» (источник «Сайт») и передаёт его
 * провайдеру (pay-providers.js). Пока провайдеры не подключены (E4, E6, E7),
 * заказ не создаётся: страница пишет, что оплата откроется позже.
 *
 * L9: на странице — ссылки на оферту и политику, контакты ИП, галочка
 * «согласна получать письма» (не отмечена заранее) → CrmClient.marketingOptIn.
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
const sellable = (p) => isTopup(p) || (p.price !== null && p.price !== undefined && p.price > 0);

async function loadOnSale(slug) {
  const s = String(slug || '').trim().toLowerCase();
  if (!/^[a-z0-9-]{1,80}$/.test(s)) {throw bad('Страница не найдена', 404);}
  const p = await CrmProduct.findOne({ slug: s, active: true, archivedAt: null }).lean();
  if (!p) {throw bad('Страница не найдена', 404);}
  return p;
}

/** То, что видит клиентка. Никаких ID сторов, писем и внутренних заметок. */
function publicView(p, ctx) {
  return {
    slug: p.slug,
    name: p.name,
    desc: descLines(p.desc),
    grant: grantText(p, ctx),
    price: p.price,
    cur: p.cur,
    topup: isTopup(p) ? { min: TOPUP_MIN, max: TOPUP_MAX, cur: 'BYN' } : null,
    sellable: sellable(p),
    giftAllowed: (p.grant || {}).type !== 'deposit',
    inApp: !['none', 'tier2', 'deposit'].includes((p.grant || {}).type),
    methods: providers.availableMethods(),
    legal: LEGAL,
  };
}

/** GET /api/pay/:slug */
async function pageData(slug) {
  const [p, ctx] = await Promise.all([loadOnSale(slug), catalogCtx()]);
  return publicView(p, ctx);
}

function priceFor(p, amount) {
  if (isTopup(p)) {
    const a = round2(amount);
    if (!(a >= TOPUP_MIN && a <= TOPUP_MAX)) {throw bad(`Сумма пополнения — от ${TOPUP_MIN} до ${TOPUP_MAX} BYN`);}
    return { price: a, cur: 'BYN' };
  }
  if (!sellable(p)) {throw bad('Стоимость по договорённости — напишите менеджеру');}
  return { price: round2(p.price), cur: p.cur || 'BYN' };
}

/** POST /api/pay/quote { slug, code, amount } → { price, discount, total, cur, code } */
async function quote({ slug, code, amount }) {
  const p = await loadOnSale(slug);
  const { price, cur } = priceFor(p, amount);
  if (!code) {return { price, discount: 0, total: price, cur, code: null };}
  if (isTopup(p)) {throw bad('Промокод не действует на пополнение баланса');}
  const r = await checkPromo(code, p, price);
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
 * body: { slug, email, name, amount, promoCode, gift: { email, name }, method, consent }
 * → { orderNum, next }
 */
async function checkout(body, now = new Date()) {
  const p = await loadOnSale(body.slug);
  const email = normEmail(body.email);
  if (!EMAIL_RX.test(email)) {throw bad('Проверьте почту');}
  const method = String(body.method || '');
  if (!providers.availableMethods().some((m) => m.id === method)) {
    throw bad('Оплата на этой странице откроется в ближайшие дни. Пока напишите менеджеру — поможем оплатить.');
  }
  const { price, cur } = priceFor(p, body.amount);

  let promo = null;
  if (body.promoCode) {
    if (isTopup(p)) {throw bad('Промокод не действует на пополнение баланса');}
    promo = await checkPromo(body.promoCode, p, price);
  }
  const discount = promo ? promo.discount : 0;
  if (!(price - discount > 0)) {throw bad('Сумма к оплате должна быть больше нуля');}

  let giftEmail = null;
  if (body.gift && body.gift.email) {
    if ((p.grant || {}).type === 'deposit') {throw bad('Пополнение баланса нельзя подарить');}
    giftEmail = normEmail(body.gift.email);
    if (!EMAIL_RX.test(giftEmail)) {throw bad('Проверьте почту получательницы');}
    if (giftEmail === email) {throw bad('Почта получательницы совпадает с вашей');}
  }

  const name = String(body.name || '').trim().slice(0, 120);
  const client = await clientForEmail(email, name);
  if (body.consent) {
    client.marketingOptIn = now;
    client.marketingOptOut = null;
    await client.save();
  }
  let gift = { name: null, email: null, recipientClientId: null };
  if (giftEmail) {
    const recipient = await clientForEmail(giftEmail, String((body.gift && body.gift.name) || '').trim().slice(0, 120));
    gift = { name: recipient.name || null, email: giftEmail, recipientClientId: recipient._id };
  }

  if (promo) {await takePromo(promo.promo);}
  const num = await CrmCounter.nextOrderNum();
  const history = [{ at: now, who: 'Сайт', text: `Заказ со страницы оплаты pay.chitatel.app/${p.slug}` }];
  if (promo) {history.push({ at: now, who: 'Сайт', text: `Применён промокод ${promo.code} (−${discount} ${cur})` });}
  if (gift.email) {history.push({ at: now, who: 'Сайт', text: `Подарок для ${gift.email}: доступ получит она` });}
  let order;
  try {
    order = await CrmOrder.create({
      _id: new mongoose.Types.ObjectId(),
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
      deadline: new Date(now.getTime() + DEADLINE_DAYS * 864e5),
      gift,
      payToken: crypto.randomBytes(18).toString('base64url'),
      history,
    });
  } catch (err) {
    if (promo) {await releasePromo(promo.code);}
    throw err;
  }
  await logEvent(client._id, order, `Заказ №${num} со страницы оплаты: ${p.name}, ${round2(price - discount)} ${cur}`);

  const next = await providers.startPayment(order, method, { product: p, client });
  return { orderNum: num, next };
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
    methods: state === 'open' ? providers.availableMethods() : [],
    legal: LEGAL,
  };
}

/** POST /api/pay/o/:num { k, method } → { orderNum, next } */
async function payInvoice(num, { k, method }) {
  const order = await loadInvoice(num, k);
  if (!PAYABLE.includes(order.status)) {throw bad('Этот счёт уже оплачен или закрыт', 409);}
  if (!providers.availableMethods().some((m) => m.id === method)) {
    throw bad('Оплата на этой странице откроется в ближайшие дни. Пока напишите менеджеру — поможем оплатить.');
  }
  const p = order.productId ? await CrmProduct.findById(order.productId).lean() : null;
  const client = await CrmClient.findById(order.clientId);
  const next = await providers.startPayment(order, method, { product: p, client });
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
  publicView,
  pageData,
  quote,
  checkout,
  invoiceData,
  payInvoice,
  payLinkFor,
};
