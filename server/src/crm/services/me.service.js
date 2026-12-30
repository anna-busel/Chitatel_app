const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const logger = require('../../config/logger');
const { AppError } = require('../../middleware/error');
const CrmClient = require('../models/CrmClient');
const CrmOrder = require('../models/CrmOrder');
const CrmProduct = require('../models/CrmProduct');
const CrmBalanceOp = require('../models/CrmBalanceOp');
const CrmSend = require('../models/CrmSend');
const { crmJwt } = require('./token.service');
const { round2 } = require('./view.helpers');
const { grantText, catalogCtx } = require('./products.service');

/**
 * Личный кабинет на сайте pay.chitatel.app/me (CRM-PLAN E5a, 30.12.2026).
 *
 *   requestLink(email) — ссылка для входа на почту. Ответ одинаковый, есть
 *     клиентка с такой почтой или нет. Повтор не чаще раза в минуту на почту
 *     (плюс общий лимит запросов на роуте). Ссылка — подписанный токен
 *     (scope 'crm-me-link', 30 мин), одноразовый: использованные jti
 *     помнятся в процессе до истечения срока.
 *   login(linkToken) — токен сессии (scope 'crm-me', 24 ч) для заголовка
 *     Authorization. Токены приложения и CRM он не заменяет: CRM принимает
 *     только scope 'crm', приложение отбивает любые 'crm*'.
 *   overview(email) — имя, почты, баланс и история операций, заказы и
 *     подарки, что открыто, ссылка на оплату неоплаченного счёта.
 *   resendLetter(email, num) — письмо после оплаты ещё раз (ссылки на
 *     каналы, вход в приложение), не чаще раза в 10 минут на заказ.
 *
 * Кабинет ничего не продаёт: пополнение баланса — страница
 * pay.chitatel.app/balance, оплата — страницы продуктов и счета.
 */

const LINK_TTL_SEC = 30 * 60;
const SESSION_TTL = '24h';
const LINK_SCOPE = 'crm-me-link';
const SESSION_SCOPE = 'crm-me';
const RESEND_LINK_MS = 60 * 1000;
const RESEND_LETTER_MS = 10 * 60 * 1000;
const PAY_BASE = 'https://pay.chitatel.app';
const MANAGER_URL = 'https://t.me/manager_bookclub';

const STATUS_TEXT = {
  new: 'Не оплачен',
  partial: 'Оплачен частично',
  confirm: 'Оплата проверяется',
  paid: 'Оплачен',
  free: 'Выдан',
  refund: 'Возврат',
};
const SOURCE_TEXT = { app_store: 'App Store', google_play: 'Google Play' };
const ACCESS = ['paid', 'free', 'partial', 'confirm'];

const bad = (message, status = 400, code = 'VALIDATION_ERROR') => new AppError(code, message, status);
const normEmail = (v) => String(v || '').trim().toLowerCase();
const EMAIL_RX = /^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,}$/;

// Повтор ссылки на ту же почту и использованные ссылки (один процесс pm2).
const lastLinkAt = new Map();
const usedJti = new Map();

function cleanup(now = Date.now()) {
  for (const [k, t] of lastLinkAt) {if (now - t > RESEND_LINK_MS) {lastLinkAt.delete(k);}}
  for (const [k, exp] of usedJti) {if (exp < now) {usedJti.delete(k);}}
}

/** Действующая карточка клиентки по почте (не объединённая). */
function clientByEmail(email) {
  return CrmClient.findOne({ mergedInto: null, $or: [{ 'emails.email': email }, { primaryEmail: email }] });
}

function linkFor(email) {
  const token = jwt.sign({ scope: LINK_SCOPE, email, jti: crypto.randomBytes(12).toString('hex') }, crmJwt.secret, { expiresIn: LINK_TTL_SEC });
  return `${PAY_BASE}/me?t=${encodeURIComponent(token)}`;
}

/** POST /api/pay/me/link { email } → { sent: true } */
async function requestLink(rawEmail, now = Date.now()) {
  const email = normEmail(rawEmail);
  if (!EMAIL_RX.test(email)) {throw bad('Проверьте почту');}
  cleanup(now);
  const prev = lastLinkAt.get(email);
  if (prev && now - prev < RESEND_LINK_MS) {
    throw bad('Ссылка уже отправлена. Повторно можно через минуту', 429, 'TOO_SOON');
  }
  lastLinkAt.set(email, now);
  const client = await clientByEmail(email).select('_id name').lean();
  const out = { sent: true };
  if (!client) {return out;}
  const url = linkFor(email);
  const text = [
    client.name ? `Здравствуйте, ${client.name}!` : 'Здравствуйте!',
    '',
    'Ссылка для входа в личный кабинет Книжного клуба:',
    url,
    '',
    'Ссылка действует 30 минут и открывается один раз. В кабинете видно ваш баланс, заказы и покупки, там же можно ещё раз получить ссылки на каналы.',
    'Если вы не запрашивали вход, просто не обращайте внимания на это письмо.',
    '',
    'Книжный клуб Анны Бусел',
  ].join('\n');
  // eslint-disable-next-line global-require
  const mail = require('./crm-mail.service');
  try {
    const r = await mail.send({ to: email, subject: 'Вход в личный кабинет', text, clientId: client._id, autoKey: 'me_link' });
    if (r.status !== 'sent') {logger.warn('CRM: ссылка в кабинет не отправлена', { status: r.status });}
  } catch (err) {
    logger.warn('CRM: ссылка в кабинет не отправлена', { message: err.message });
  }
  if (process.env.NODE_ENV === 'test') {out.devLink = url;}
  return out;
}

/** POST /api/pay/me/login { t } → { token } */
function login(linkToken, now = Date.now()) {
  let d;
  try {
    d = jwt.verify(String(linkToken || ''), crmJwt.secret);
  } catch (err) {
    throw bad(err.name === 'TokenExpiredError'
      ? 'Ссылка устарела. Запросите новую, она придёт на почту'
      : 'Ссылка не подходит. Запросите новую', 401, 'LINK_INVALID');
  }
  if (!d || d.scope !== LINK_SCOPE || !d.email || !d.jti) {throw bad('Ссылка не подходит. Запросите новую', 401, 'LINK_INVALID');}
  cleanup(now);
  if (usedJti.has(d.jti)) {throw bad('Эта ссылка уже использована. Запросите новую', 401, 'LINK_USED');}
  usedJti.set(d.jti, (d.exp || 0) * 1000);
  const token = jwt.sign({ scope: SESSION_SCOPE, email: normEmail(d.email) }, crmJwt.secret, { expiresIn: SESSION_TTL });
  return { token };
}

/** Почта из токена сессии или null. */
function emailFromSession(token) {
  if (!token) {return null;}
  try {
    const d = jwt.verify(String(token), crmJwt.secret);
    return d && d.scope === SESSION_SCOPE && d.email ? normEmail(d.email) : null;
  } catch (_e) {
    return null;
  }
}

const orderTotal = (o) => round2((Number(o.price) || 0) - (Number(o.discount) || 0));
const orderPaid = (o) => round2((o.payments || []).filter((p) => !p.pending).reduce((s, p) => s + (Number(p.amount) || 0), 0));

async function loadClient(email) {
  const client = await clientByEmail(email).lean();
  if (!client) {throw bad('Кабинет не найден. Напишите менеджеру', 404, 'NOT_FOUND');}
  return client;
}

function orderView(o, { client, products, ctx, now }) {
  const p = o.productId ? products.get(String(o.productId)) : null;
  const gotGift = o.gift && o.gift.recipientClientId && String(o.gift.recipientClientId) === String(client._id)
    && String(o.clientId) !== String(client._id);
  const store = SOURCE_TEXT[o.source] || null;
  const total = orderTotal(o);
  const open = ['new', 'partial'].includes(o.status);
  const lastSent = o.lastPaidLetterAt ? new Date(o.lastPaidLetterAt).getTime() : 0;
  return {
    num: o.num,
    at: o.createdAt || null,
    name: p ? p.name : o.productTitle || 'Заказ',
    opens: p ? grantText(p, ctx) : '',
    total,
    paid: orderPaid(o),
    cur: o.cur || 'BYN',
    status: o.status,
    statusText: STATUS_TEXT[o.status] || o.status,
    store,
    gift: gotGift ? { from: true } : (o.gift && o.gift.email ? { to: o.gift.email } : null),
    payUrl: open && o.payToken && !store ? `${PAY_BASE}/o/${o.num}?k=${o.payToken}` : null,
    canResend: Boolean(p) && !store && !o.purchaseId && ['site', 'manual'].includes(o.source) && ACCESS.includes(o.status)
      && !(lastSent && now - lastSent < RESEND_LETTER_MS),
  };
}

/** GET /api/pay/me → кабинет */
async function overview(email, now = Date.now()) {
  const client = await loadClient(email);
  const [orders, ops, ctx] = await Promise.all([
    CrmOrder.find({
      status: { $ne: 'fake' },
      $or: [{ clientId: client._id }, { 'gift.recipientClientId': client._id }],
    }).sort({ createdAt: -1 }).limit(200).lean(),
    CrmBalanceOp.find({ clientId: client._id }).sort({ at: -1 }).limit(100).lean(),
    catalogCtx(),
  ]);
  const ids = [...new Set(orders.map((o) => o.productId).filter(Boolean).map(String))];
  const prods = ids.length ? await CrmProduct.find({ _id: { $in: ids } }).lean() : [];
  const products = new Map(prods.map((p) => [String(p._id), p]));
  const sends = orders.length
    ? await CrmSend.find({ orderId: { $in: orders.map((o) => o._id) }, autoKey: 'paid', status: 'sent' }).select('orderId at').lean()
    : [];
  const lastByOrder = new Map();
  sends.forEach((s) => {
    const k = String(s.orderId);
    const t = new Date(s.at).getTime();
    if (!lastByOrder.has(k) || lastByOrder.get(k) < t) {lastByOrder.set(k, t);}
  });
  const emails = [...new Set([client.primaryEmail, ...(client.emails || []).map((e) => e.email)].filter(Boolean))];
  return {
    name: client.name || '',
    email: client.primaryEmail || email,
    emails,
    balance: round2(client.balance),
    balanceUrl: `${PAY_BASE}/balance`,
    managerUrl: MANAGER_URL,
    ops: ops.map((op) => ({ at: op.at, amount: round2(op.amount), reason: op.reason || '' })),
    orders: orders.map((o) => orderView({ ...o, lastPaidLetterAt: lastByOrder.get(String(o._id)) || null }, { client, products, ctx, now })),
  };
}

/** POST /api/pay/me/orders/:num/resend → { sent, to } */
async function resendLetter(email, rawNum, now = Date.now()) {
  const client = await loadClient(email);
  const n = parseInt(rawNum, 10);
  if (!Number.isInteger(n) || n <= 0) {throw bad('Заказ не найден', 404, 'NOT_FOUND');}
  const order = await CrmOrder.findOne({
    num: n,
    status: { $ne: 'fake' },
    $or: [{ clientId: client._id }, { 'gift.recipientClientId': client._id }],
  });
  if (!order) {throw bad('Заказ не найден', 404, 'NOT_FOUND');}
  if (!ACCESS.includes(order.status)) {throw bad('Ссылки придут после оплаты заказа', 400);}
  if (order.purchaseId || !['site', 'manual'].includes(order.source)) {
    throw bad('Это покупка в приложении, она открывается в приложении ЧИТАТЕЛЬ', 400);
  }
  const last = await CrmSend.findOne({ orderId: order._id, autoKey: 'paid', status: 'sent' }).sort({ at: -1 }).select('at').lean();
  if (last && now - new Date(last.at).getTime() < RESEND_LETTER_MS) {
    throw bad('Письмо уже отправлено. Повторно можно через 10 минут', 429, 'TOO_SOON');
  }
  // eslint-disable-next-line global-require
  const mail = require('./crm-mail.service');
  const r = await mail.notifyPaid(order, { force: true });
  if (r.status !== 'sent') {
    logger.warn('CRM: письмо из кабинета не отправлено', { status: r.status, num: order.num });
    throw bad('Не получилось отправить письмо. Напишите менеджеру', 503, 'MAIL_FAILED');
  }
  const toGift = order.gift && order.gift.email && String(order.clientId) === String(client._id);
  return { sent: true, to: toGift ? order.gift.email : client.primaryEmail };
}

module.exports = {
  LINK_SCOPE,
  SESSION_SCOPE,
  RESEND_LETTER_MS,
  requestLink,
  login,
  emailFromSession,
  overview,
  resendLetter,
  _reset: () => { lastLinkAt.clear(); usedJti.clear(); },
};
