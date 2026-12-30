/**
 * bePaid — оплата картой на их странице (CRM-PLAN E4), 30.12.2026.
 *
 * 1. Заказ на pay.chitatel.app → createCheckout(): POST
 *    https://checkout.bepaid.by/ctp/api/checkouts (Basic shop_id:secret_key),
 *    сумма — остаток заказа в минимальных единицах (BYN, USD, EUR — валюты
 *    магазина 27205), tracking_id = crm:<id заказа>, notification_url — наш
 *    вебхук. Клиентка уходит на redirect_url и после оплаты возвращается на
 *    страницу счёта pay.chitatel.app/o/<номер>?k=<ключ>.
 * 2. Уведомление → POST /api/webhooks/bepaid. Подлинность: Basic
 *    shop_id:secret_key в Authorization (так bePaid подписывает уведомления
 *    по документации) или подпись Content-Signature (RSA-SHA256, публичный
 *    ключ магазина BEPAID_PUBLIC_KEY; считается по телу запроса — если
 *    express уже разобрал JSON, подпись может не сойтись, тогда решает Basic).
 *    Успешный платёж → provider-payment.recordProviderPayment (доступ и
 *    письмо «Доступ открыт» — как у платежа менеджера); успешный возврат →
 *    order-actions.refundOrder.
 *    Повтор уведомления ничего не задваивает (extId = uid транзакции).
 *
 * Ключи — server/.env: BEPAID_SHOP_ID, BEPAID_SECRET_KEY, BEPAID_PUBLIC_KEY;
 * BEPAID_TEST=1 — тестовый режим bePaid (тестовые карты, деньги не идут).
 * Без BEPAID_TEST тестовые уведомления не проводятся.
 */
const crypto = require('crypto');
const logger = require('../../config/logger');
const { AppError } = require('../../middleware/error');
const CrmOrder = require('../models/CrmOrder');

const CHECKOUT_URL = 'https://checkout.bepaid.by/ctp/api/checkouts';
const API_BASE = process.env.PUBLIC_API_URL || 'https://api.chitatel.app';
const PAY_BASE = 'https://pay.chitatel.app';
const CURRENCIES = ['BYN', 'USD', 'EUR'];
const TRACK_PREFIX = 'crm:';

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const env = () => ({
  shopId: String(process.env.BEPAID_SHOP_ID || '').trim(),
  secret: String(process.env.BEPAID_SECRET_KEY || '').trim(),
  publicKey: String(process.env.BEPAID_PUBLIC_KEY || '').trim(),
  test: process.env.BEPAID_TEST === '1',
});

function configured() {
  const e = env();
  return Boolean(e.shopId && e.secret);
}

const basicAuth = (e) => `Basic ${Buffer.from(`${e.shopId}:${e.secret}`).toString('base64')}`;
const unavailable = (msg = 'Оплата картой сейчас недоступна, выберите другой способ') =>
  new AppError('METHOD_UNAVAILABLE', msg, 400);

/** Страница счёта, куда bePaid вернёт клиентку. */
function invoiceUrl(order) {
  return `${PAY_BASE}/o/${order.num}?k=${order.payToken}`;
}

/**
 * Создать оплату в bePaid → { type: 'redirect', url }.
 * ctx.left — остаток к оплате (часть могла уйти с баланса); ctx.product, ctx.client.
 */
async function createCheckout(order, ctx = {}, fetchImpl = global.fetch) {
  const e = env();
  if (!configured()) {throw unavailable();}
  const cur = order.cur || 'BYN';
  if (!CURRENCIES.includes(cur)) {throw unavailable(`Картой через bePaid можно оплатить заказ в BYN, USD или EUR, а этот — в ${cur}`);}
  const left = round2(ctx.left);
  if (!(left > 0)) {throw unavailable('По этому заказу нечего оплачивать');}
  if (!order.payToken) {throw unavailable();}
  const name = (ctx.product && ctx.product.name) || order.productTitle || 'Заказ';
  const email = ctx.client && ctx.client.primaryEmail;
  const back = invoiceUrl(order);
  const body = {
    checkout: {
      test: e.test,
      transaction_type: 'payment',
      attempts: 3,
      settings: {
        success_url: back,
        decline_url: back,
        fail_url: back,
        cancel_url: back,
        notification_url: `${API_BASE}/api/webhooks/bepaid`,
        language: 'ru',
        customer_fields: { visible: ['email'], read_only: ['email'] },
      },
      order: {
        currency: cur,
        amount: Math.round(left * 100),
        description: `Заказ №${order.num}: ${name}`.slice(0, 255),
        tracking_id: `${TRACK_PREFIX}${order._id}`,
      },
      customer: email ? { email } : undefined,
    },
  };
  let res;
  let data = null;
  try {
    res = await fetchImpl(CHECKOUT_URL, {
      method: 'POST',
      headers: {
        Authorization: basicAuth(e),
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-API-Version': '2',
      },
      body: JSON.stringify(body),
    });
    data = await res.json().catch(() => null);
  } catch (err) {
    logger.error('bePaid: оплата не создана (сеть)', { orderId: String(order._id), message: err.message });
    throw unavailable();
  }
  const url = data && data.checkout && data.checkout.redirect_url;
  if (!res.ok || !url) {
    logger.error('bePaid: оплата не создана', {
      orderId: String(order._id),
      status: res.status,
      message: data && (data.message || (data.errors && JSON.stringify(data.errors))),
    });
    throw unavailable();
  }
  order.history = order.history || [];
  order.history.push({ at: new Date(), who: 'Сайт', text: `Оплата картой через bePaid: ${String(left).replace('.', ',')} ${cur}, клиентка ушла на страницу bePaid${e.test ? ' (тестовый режим)' : ''}` });
  try { await order.save(); } catch (err) { logger.warn('bePaid: история заказа не сохранена', { message: err.message }); }
  return { type: 'redirect', url };
}

/* --------------------------- уведомления --------------------------- */

function pemFromBase64(b64) {
  const body = String(b64).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const lines = body.match(/.{1,64}/g) || [];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join('\n')}\n-----END PUBLIC KEY-----\n`;
}

/** Уведомление от bePaid? Basic shop:secret или подпись Content-Signature. */
function isAuthentic(rawBody, headers = {}) {
  const e = env();
  if (!configured()) {return false;}
  const auth = String(headers.authorization || headers.Authorization || '');
  const want = basicAuth(e);
  if (auth.length === want.length && crypto.timingSafeEqual(Buffer.from(auth), Buffer.from(want))) {return true;}
  const sig = headers['content-signature'] || headers['Content-Signature'];
  if (sig && e.publicKey) {
    try {
      return crypto.verify('sha256', Buffer.from(rawBody), pemFromBase64(e.publicKey), Buffer.from(String(sig), 'base64'));
    } catch (err) {
      logger.warn('bePaid: подпись не проверена', { message: err.message });
    }
  }
  return false;
}

/** Из уведомления (формат транзакции или checkout) → что важно нам. */
function parseNotification(body) {
  if (!body || typeof body !== 'object') {return null;}
  const tx = body.transaction;
  if (tx && typeof tx === 'object') {
    return {
      uid: tx.uid || null,
      status: tx.status || null,
      type: tx.type || 'payment',
      amount: Number(tx.amount),
      currency: tx.currency || null,
      trackingId: tx.tracking_id || null,
      test: Boolean(tx.test),
      refundOf: tx.parent_uid || null,
    };
  }
  const c = body.checkout && typeof body.checkout === 'object' ? body.checkout : body;
  if (c && c.order) {
    const gw = (c.gateway_response && (c.gateway_response.payment || c.gateway_response.refund)) || {};
    return {
      uid: gw.uid || c.token || null,
      status: c.status || gw.status || null,
      type: c.transaction_type || 'payment',
      amount: Number(c.order.amount),
      currency: c.order.currency || null,
      trackingId: c.order.tracking_id || null,
      test: Boolean(c.test),
      refundOf: null,
    };
  }
  return null;
}

async function findOrder(trackingId) {
  const t = String(trackingId || '');
  if (!t.startsWith(TRACK_PREFIX)) {return null;}
  const id = t.slice(TRACK_PREFIX.length);
  if (!/^[a-f0-9]{24}$/i.test(id)) {return null;}
  return CrmOrder.findById(id);
}

/**
 * Разобрать уведомление. Возвращает { status: 401 } для чужих запросов,
 * иначе { status: 200, result } — bePaid повторяет только при не-200.
 * Ошибка базы пробрасывается (роут ответит 500, bePaid повторит).
 */
async function handleNotification(rawBody, headers, deps = {}) {
  const actions = deps.actions || {
    recordProviderPayment: require('./provider-payment.service').recordProviderPayment,
    refundOrder: require('./order-actions.service').refundOrder,
  };
  if (!isAuthentic(rawBody, headers)) {
    logger.warn('bePaid: уведомление без верной подписи');
    return { status: 401, result: 'unauthorized' };
  }
  let body = null;
  try { body = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody)); } catch (_) { body = null; }
  const n = parseNotification(body);
  if (!n || !n.trackingId) {return { status: 200, result: 'ignored' };}
  const order = await findOrder(n.trackingId);
  if (!order) {
    logger.warn('bePaid: заказ уведомления не найден', { trackingId: n.trackingId, uid: n.uid });
    return { status: 200, result: 'no_order' };
  }
  if (n.test && !env().test) {
    logger.warn('bePaid: тестовое уведомление в боевом режиме — не проводим', { orderId: String(order._id), uid: n.uid });
    return { status: 200, result: 'test_ignored' };
  }
  if (n.status !== 'successful') {return { status: 200, result: `status_${n.status || 'none'}` };}
  const amount = round2(n.amount / 100);
  if (n.type === 'refund') {
    if (order.status === 'refund') {return { status: 200, result: 'refund_duplicate' };}
    if (!['paid', 'partial'].includes(order.status)) {return { status: 200, result: 'refund_skipped' };}
    await actions.refundOrder(order, { amount, mode: 'money', reason: `Возврат в bePaid (${n.uid || 'без номера'})` },
      { id: null, name: 'bePaid', role: 'owner' });
    return { status: 200, result: 'refunded' };
  }
  if (n.type !== 'payment') {return { status: 200, result: `type_${n.type}` };}
  const r = await actions.recordProviderPayment(order, {
    amount, cur: n.currency, method: 'bepaid', extId: n.uid,
  });
  return { status: 200, result: r.action };
}

module.exports = {
  CHECKOUT_URL,
  CURRENCIES,
  configured,
  createCheckout,
  isAuthentic,
  parseNotification,
  handleNotification,
  pemFromBase64,
  invoiceUrl,
};
