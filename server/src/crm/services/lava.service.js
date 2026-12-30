/**
 * lava.top — оплата в рублях, долларах и евро на их странице (CRM-PLAN E6), 30.12.2026.
 *
 * Решение Гиорги 30.12: цены как на сайте Анны — у продукта CRM кроме цены
 * в BYN фиксированные цены в RUB и USD (CrmProduct.altPrices). bePaid берёт
 * BYN, lava — рубли или доллары по цене продукта, без пересчёта по курсу.
 *
 * 1. Заказ на pay.chitatel.app → createInvoice(): POST
 *    https://gate.lava.top/api/v3/invoice (заголовок X-Api-Key) на продукт
 *    кабинета «Оплата заказа Книжного клуба Анны Бусел» (LAVA_PRODUCT_ID,
 *    опция «Цена по запросу через API») с суммой — остаток заказа, валюта
 *    заказа (RUB, USD, EUR). clientUtm.utm_content = crm:<id заказа>, id
 *    счёта пишется в order.extRef. Клиентка уходит на paymentUrl и после
 *    оплаты возвращается на страницу счёта pay.chitatel.app/o/<номер>?k=…
 *    (lava добавляет invoiceId и status; доступ по status не открываем —
 *    только по уведомлению).
 * 2. Уведомление → POST /api/webhooks/lava. Подлинность: заголовок X-Api-Key
 *    = LAVA_WEBHOOK_KEY (в кабинете у вебхука «API key вашего сервиса»).
 *    Вебхук кабинета получает все продажи Анны — проводим только продукт
 *    LAVA_PRODUCT_ID, остальное отвечаем 200 и пропускаем. Форматы: v3
 *    ({version: 3, eventType, data.object}), прежний ({eventType, contractId,
 *    amount, currency, status, clientUtm}) и конверт возвратов ({event_type,
 *    data}). payment.success → provider-payment.recordProviderPayment;
 *    refund.success → order-actions.refundOrder. Повтор ничего не задваивает
 *    (extId = id платежа lava).
 *
 * server/.env: LAVA_API_KEY, LAVA_PRODUCT_ID, LAVA_WEBHOOK_KEY; LAVA_OFFER_ID —
 * если задан, offerId не ищется через API.
 */
const crypto = require('crypto');
const logger = require('../../config/logger');
const { AppError } = require('../../middleware/error');
const CrmOrder = require('../models/CrmOrder');

const GATE = 'https://gate.lava.top';
const PAY_BASE = 'https://pay.chitatel.app';
const CURRENCIES = ['RUB', 'USD', 'EUR'];
const UTM_PREFIX = 'crm:';

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const env = () => ({
  apiKey: String(process.env.LAVA_API_KEY || '').trim(),
  productId: String(process.env.LAVA_PRODUCT_ID || '').trim(),
  offerId: String(process.env.LAVA_OFFER_ID || '').trim(),
  webhookKey: String(process.env.LAVA_WEBHOOK_KEY || '').trim(),
});

function configured() {
  const e = env();
  return Boolean(e.apiKey && (e.productId || e.offerId));
}

const unavailable = (msg = 'Оплата через lava.top сейчас недоступна, выберите другой способ') =>
  new AppError('METHOD_UNAVAILABLE', msg, 400);

const invoiceUrl = (order) => `${PAY_BASE}/o/${order.num}?k=${order.payToken}`;

/* ------------------------------ offerId ------------------------------ */

let offerCache = null;

/**
 * Оффер продукта LAVA_PRODUCT_ID: GET /api/v2/products?feedVisibility=ALL, items[].offers[0].id.
 * 30.12: без feedVisibility=ALL lava не отдаёт скрытые продукты, а наш (цена по запросу
 * через API) скрыт с витрины всегда.
 */
async function resolveOfferId(fetchImpl = global.fetch) {
  const e = env();
  if (e.offerId) {return e.offerId;}
  if (offerCache && offerCache.productId === e.productId) {return offerCache.offerId;}
  let before = null;
  for (let page = 0; page < 10; page += 1) {
    const q = `?feedVisibility=ALL${before ? `&beforeCreatedAt=${encodeURIComponent(before)}` : ''}`;
    // eslint-disable-next-line no-await-in-loop
    const res = await fetchImpl(`${GATE}/api/v2/products${q}`, { headers: { 'X-Api-Key': e.apiKey, Accept: 'application/json' } });
    // eslint-disable-next-line no-await-in-loop
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) {
      logger.error('lava: список продуктов не получен', { status: res.status });
      return null;
    }
    const items = Array.isArray(data) ? data : data.items || [];
    for (const it of items) {
      const p = it && (it.data || it);
      if (p && p.id === e.productId) {
        const offer = (p.offers || [])[0];
        if (offer && offer.id) {
          offerCache = { productId: e.productId, offerId: offer.id };
          return offer.id;
        }
      }
    }
    if (!data.nextPage) {break;}
    before = typeof data.nextPage === 'string' ? data.nextPage : data.nextPage.beforeCreatedAt || null;
    if (!before) {break;}
  }
  logger.error('lava: продукт для счетов не найден в кабинете', { productId: e.productId });
  return null;
}

/* ------------------------------- счёт ------------------------------- */

/**
 * Создать счёт в lava → { type: 'redirect', url }.
 * ctx.left — остаток к оплате; ctx.client.
 */
async function createInvoice(order, ctx = {}, fetchImpl = global.fetch) {
  const e = env();
  if (!configured()) {throw unavailable();}
  const cur = order.cur || 'BYN';
  if (!CURRENCIES.includes(cur)) {throw unavailable(`Через lava.top можно оплатить заказ в рублях, долларах или евро, а этот — в ${cur}`);}
  const left = round2(ctx.left);
  if (!(left > 0)) {throw unavailable('По этому заказу нечего оплачивать');}
  if (!order.payToken) {throw unavailable();}
  const email = ctx.client && ctx.client.primaryEmail;
  if (!email) {throw unavailable('Для оплаты через lava.top нужна почта');}
  let offerId;
  try {
    offerId = await resolveOfferId(fetchImpl);
  } catch (err) {
    logger.error('lava: оффер не получен (сеть)', { message: err.message });
  }
  if (!offerId) {throw unavailable();}
  const back = invoiceUrl(order);
  const body = {
    email,
    offerId,
    currency: cur,
    amount: left,
    buyerLanguage: 'RU',
    clientUtm: { utm_source: 'crm', utm_content: `${UTM_PREFIX}${order._id}` },
    successful_return_url: back,
    failure_return_url: back,
    cancel_return_url: back,
  };
  let res;
  let data = null;
  try {
    res = await fetchImpl(`${GATE}/api/v3/invoice`, {
      method: 'POST',
      headers: { 'X-Api-Key': e.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });
    data = await res.json().catch(() => null);
  } catch (err) {
    logger.error('lava: счёт не создан (сеть)', { orderId: String(order._id), message: err.message });
    throw unavailable();
  }
  const url = data && data.paymentUrl;
  if (!res.ok || !url) {
    logger.error('lava: счёт не создан', {
      orderId: String(order._id),
      status: res.status,
      message: data && (data.error || data.message || JSON.stringify(data).slice(0, 500)),
    });
    throw unavailable();
  }
  if (data.id) {order.extRef = String(data.id);}
  order.history = order.history || [];
  order.history.push({ at: new Date(), who: 'Сайт', text: `Оплата через lava.top: ${String(left).replace('.', ',')} ${cur}, клиентка ушла на страницу lava.top${data.id ? ` (счёт ${data.id})` : ''}` });
  try { await order.save(); } catch (err) { logger.warn('lava: заказ не сохранён после счёта', { message: err.message }); }
  return { type: 'redirect', url };
}

/* ---------------------------- уведомления ---------------------------- */

function isAuthentic(headers = {}) {
  const want = env().webhookKey;
  if (!want) {return false;}
  const got = String(headers['x-api-key'] || headers['X-Api-Key'] || '');
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

const utmOf = (o) => {
  if (!o || typeof o !== 'object') {return null;}
  const u = o.utm || o.clientUtm || null;
  return u ? u.content || u.utm_content || null : null;
};

/** Уведомление (любой из трёх форматов) → что важно нам. */
function parseWebhook(body) {
  if (!body || typeof body !== 'object') {return null;}
  // v3: { version: 3, eventId, eventType, data: { object } }
  if (body.version && body.data && body.data.object) {
    const o = body.data.object;
    const isRefund = String(body.eventType || '').startsWith('refund');
    return {
      event: body.eventType || null,
      id: isRefund ? o.paymentIntentId || null : o.id || null,
      refundId: isRefund ? o.id || null : null,
      status: o.status || null,
      amount: Number((o.amount && (o.amount.total !== undefined ? o.amount.total : o.amount.amount)) || 0),
      currency: (o.amount && o.amount.currency) || null,
      productId: (o.product && o.product.id) || null,
      utm: utmOf(o),
    };
  }
  // Конверт возвратов и чарджбэков: { event_id, event_type, data }
  if (body.event_type && body.data && typeof body.data === 'object') {
    const d = body.data;
    return {
      event: body.event_type,
      id: d.payment_intent_id || d.payment_id || d.contract_id || d.invoice_id || null,
      refundId: d.refund_id || null,
      status: 'COMPLETED',
      amount: Number(d.amount || 0),
      currency: d.currency || null,
      productId: (d.product && (d.product.product_id || d.product.id)) || null,
      utm: utmOf(d),
    };
  }
  // Прежний формат: { eventType, contractId, amount, currency, status, clientUtm }
  if (body.eventType) {
    return {
      event: body.eventType,
      id: body.contractId || null,
      refundId: null,
      status: body.status || null,
      amount: Number(body.amount || 0),
      currency: body.currency || null,
      productId: (body.product && body.product.id) || null,
      utm: utmOf(body),
    };
  }
  return null;
}

async function findOrder(n) {
  const u = String(n.utm || '');
  if (u.startsWith(UTM_PREFIX)) {
    const id = u.slice(UTM_PREFIX.length);
    if (/^[a-f0-9]{24}$/i.test(id)) {
      const o = await CrmOrder.findById(id);
      if (o) {return o;}
    }
  }
  if (n.id) {
    const o = await CrmOrder.findOne({ $or: [{ extRef: String(n.id) }, { 'payments.extId': String(n.id) }] });
    if (o) {return o;}
  }
  return null;
}

/**
 * Сумма уведомления. В прежнем формате — рубли с копейками (2049.85); в v3
 * поле amount.total описано без единиц. Если число ровно в 100 раз больше
 * остатка заказа — это копейки.
 */
function amountFor(n, order, left) {
  const a = round2(n.amount);
  if (left > 0 && Math.abs(a - left * 100) < 1 && Math.abs(a - left) >= 1) {return round2(a / 100);}
  return a;
}

const OK_STATUS = ['completed', 'success', 'successful', 'paid'];

/**
 * Разобрать уведомление → { status, result }. 401 — чужой запрос; 200 — всё
 * остальное (lava повторяет при не-2xx до 20 раз). Ошибка базы пробрасывается.
 */
async function handleWebhook(rawBody, headers, deps = {}) {
  const actions = deps.actions || {
    recordProviderPayment: require('./provider-payment.service').recordProviderPayment,
    refundOrder: require('./order-actions.service').refundOrder,
  };
  const leftOf = deps.leftOf || require('./order-actions.service').leftOf;
  if (!isAuthentic(headers)) {
    logger.warn('lava: уведомление без верного ключа');
    return { status: 401, result: 'unauthorized' };
  }
  let body = null;
  try { body = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody)); } catch (_) { body = null; }
  const n = parseWebhook(body);
  if (!n || !n.event) {return { status: 200, result: 'ignored' };}
  const e = env();
  if (n.productId && e.productId && n.productId !== e.productId) {return { status: 200, result: 'other_product' };}
  const order = await findOrder(n);
  if (!order) {
    if (n.productId === e.productId) {logger.warn('lava: заказ уведомления не найден', { id: n.id, event: n.event });}
    return { status: 200, result: 'no_order' };
  }

  if (n.event === 'refund.success') {
    if (order.status === 'refund') {return { status: 200, result: 'refund_duplicate' };}
    if (!['paid', 'partial'].includes(order.status)) {return { status: 200, result: 'refund_skipped' };}
    const paid = (order.payments || []).filter((p) => !p.pending).reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const amount = round2(n.amount > 0 && n.amount <= paid + 0.01 ? n.amount : paid);
    await actions.refundOrder(order, { amount, mode: 'money', reason: `Возврат в lava.top (${n.refundId || n.id || 'без номера'})` },
      { id: null, name: 'lava.top', role: 'owner' });
    return { status: 200, result: 'refunded' };
  }
  if (n.event !== 'payment.success') {return { status: 200, result: `event_${n.event}` };}
  if (n.status && !OK_STATUS.includes(String(n.status).toLowerCase())) {return { status: 200, result: `status_${n.status}` };}
  const r = await actions.recordProviderPayment(order, {
    amount: amountFor(n, order, round2(leftOf(order))),
    cur: n.currency,
    method: 'lava',
    extId: n.id,
  });
  return { status: 200, result: r.action };
}

module.exports = {
  GATE,
  CURRENCIES,
  configured,
  resolveOfferId,
  createInvoice,
  isAuthentic,
  parseWebhook,
  handleWebhook,
  invoiceUrl,
  _resetCache: () => { offerCache = null; },
};
