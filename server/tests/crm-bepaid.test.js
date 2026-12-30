/**
 * CRM E4 (30.12.2026): bePaid — оплата на их странице и уведомления.
 * Сеть и база не нужны: fetch подменён, действия заказа — заглушки.
 */
const crypto = require('crypto');

jest.mock('../src/config/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));
jest.mock('../src/crm/models/CrmOrder', () => ({ findById: jest.fn() }));

const CrmOrder = require('../src/crm/models/CrmOrder');
const bepaid = require('../src/crm/services/bepaid.service');

const OID = '64c0000000000000000000a1';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PUB_B64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

let order;
let actions;
const BASIC = `Basic ${Buffer.from('27205:secret-key').toString('base64')}`;

beforeEach(() => {
  jest.clearAllMocks();
  process.env.BEPAID_SHOP_ID = '27205';
  process.env.BEPAID_SECRET_KEY = 'secret-key';
  process.env.BEPAID_PUBLIC_KEY = PUB_B64;
  delete process.env.BEPAID_TEST;
  order = { _id: OID, num: 556, cur: 'BYN', status: 'partial', payToken: 'tok1234567890abcdef', productTitle: 'Разбор «4000 недель»', history: [], save: jest.fn(() => Promise.resolve()) };
  CrmOrder.findById.mockImplementation((id) => Promise.resolve(String(id) === OID ? order : null));
  actions = {
    recordProviderPayment: jest.fn(() => Promise.resolve({ action: 'added' })),
    refundOrder: jest.fn(() => Promise.resolve({})),
  };
});

describe('createCheckout', () => {
  test('счёт на остаток в копейках, возврат на страницу счёта, наш вебхук', async () => {
    const fetchMock = jest.fn(() => Promise.resolve({ ok: true, status: 201, json: () => Promise.resolve({ checkout: { token: 't', redirect_url: 'https://checkout.bepaid.by/v2/checkout?token=t' } }) }));
    const r = await bepaid.createCheckout(order, { left: 80, product: { name: 'Разбор «4000 недель»' }, client: { primaryEmail: 'm@mail.ru' } }, fetchMock);
    expect(r).toEqual({ type: 'redirect', url: 'https://checkout.bepaid.by/v2/checkout?token=t' });
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://checkout.bepaid.by/ctp/api/checkouts');
    expect(opts.headers.Authorization).toBe(BASIC);
    expect(opts.headers['X-API-Version']).toBe('2');
    const body = JSON.parse(opts.body).checkout;
    expect(body).toMatchObject({ test: false, transaction_type: 'payment' });
    expect(body.order).toEqual({ currency: 'BYN', amount: 8000, description: 'Заказ №556: Разбор «4000 недель»', tracking_id: `crm:${OID}` });
    expect(body.settings.success_url).toBe('https://pay.chitatel.app/o/556?k=tok1234567890abcdef');
    expect(body.settings.notification_url).toBe('https://api.chitatel.app/api/webhooks/bepaid');
    expect(body.settings.language).toBe('ru');
    expect(body.customer).toEqual({ email: 'm@mail.ru' });
    expect(order.history[0].text).toMatch(/bePaid: 80 BYN/);
  });

  test('BEPAID_TEST=1 — тестовый режим', async () => {
    process.env.BEPAID_TEST = '1';
    const fetchMock = jest.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ checkout: { redirect_url: 'https://x' } }) }));
    await bepaid.createCheckout(order, { left: 10 }, fetchMock);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).checkout.test).toBe(true);
  });

  test('рубли, ошибка bePaid, нет ключей — способ недоступен', async () => {
    const ok = jest.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ checkout: { redirect_url: 'https://x' } }) }));
    await expect(bepaid.createCheckout({ ...order, cur: 'RUB' }, { left: 10 }, ok)).rejects.toMatchObject({ code: 'METHOD_UNAVAILABLE' });
    const fail = jest.fn(() => Promise.resolve({ ok: false, status: 422, json: () => Promise.resolve({ message: 'bad' }) }));
    await expect(bepaid.createCheckout(order, { left: 10 }, fail)).rejects.toMatchObject({ code: 'METHOD_UNAVAILABLE' });
    delete process.env.BEPAID_SECRET_KEY;
    await expect(bepaid.createCheckout(order, { left: 10 }, ok)).rejects.toMatchObject({ code: 'METHOD_UNAVAILABLE' });
    expect(ok).not.toHaveBeenCalled();
  });
});

const txBody = (tx) => Buffer.from(JSON.stringify({ transaction: { uid: 'u-1', status: 'successful', type: 'payment', amount: 8000, currency: 'BYN', tracking_id: `crm:${OID}`, test: false, ...tx } }));

describe('уведомления', () => {
  test('без Basic и подписи — 401, ничего не проводится', async () => {
    const r = await bepaid.handleNotification(txBody(), { authorization: 'Basic eDp5' }, { actions });
    expect(r.status).toBe(401);
    expect(actions.recordProviderPayment).not.toHaveBeenCalled();
  });

  test('Basic shop:secret — платёж проводится по сумме и uid', async () => {
    const r = await bepaid.handleNotification(txBody(), { authorization: BASIC }, { actions });
    expect(r).toEqual({ status: 200, result: 'added' });
    expect(actions.recordProviderPayment).toHaveBeenCalledWith(order, { amount: 80, cur: 'BYN', method: 'bepaid', extId: 'u-1' });
  });

  test('подпись Content-Signature по сырому телу — принимается, чужая — нет', async () => {
    const raw = txBody();
    const sig = crypto.sign('sha256', raw, privateKey).toString('base64');
    expect((await bepaid.handleNotification(raw, { 'content-signature': sig }, { actions })).status).toBe(200);
    const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const bad = crypto.sign('sha256', raw, other).toString('base64');
    expect((await bepaid.handleNotification(raw, { 'content-signature': bad }, { actions })).status).toBe(401);
  });

  test('неуспешный, тестовый в боевом режиме, чужой tracking_id — 200 без оплаты', async () => {
    expect((await bepaid.handleNotification(txBody({ status: 'failed' }), { authorization: BASIC }, { actions })).result).toBe('status_failed');
    expect((await bepaid.handleNotification(txBody({ test: true }), { authorization: BASIC }, { actions })).result).toBe('test_ignored');
    expect((await bepaid.handleNotification(txBody({ tracking_id: 'gk-123' }), { authorization: BASIC }, { actions })).result).toBe('no_order');
    expect(actions.recordProviderPayment).not.toHaveBeenCalled();
  });

  test('формат checkout-уведомления тоже читается', async () => {
    const raw = Buffer.from(JSON.stringify({ checkout: { token: 'tk', status: 'successful', transaction_type: 'payment', test: false, order: { amount: 14000, currency: 'BYN', tracking_id: `crm:${OID}` }, gateway_response: { payment: { uid: 'u-9', status: 'successful' } } } }));
    await bepaid.handleNotification(raw, { authorization: BASIC }, { actions });
    expect(actions.recordProviderPayment).toHaveBeenCalledWith(order, expect.objectContaining({ amount: 140, extId: 'u-9' }));
  });

  test('успешный возврат в bePaid — возврат заказа, повтор не задваивает', async () => {
    order.status = 'paid';
    const r = await bepaid.handleNotification(txBody({ type: 'refund', uid: 'r-1', amount: 14000 }), { authorization: BASIC }, { actions });
    expect(r.result).toBe('refunded');
    expect(actions.refundOrder).toHaveBeenCalledWith(order, { amount: 140, mode: 'money', reason: 'Возврат в bePaid (r-1)' }, expect.objectContaining({ name: 'bePaid' }));
    order.status = 'refund';
    expect((await bepaid.handleNotification(txBody({ type: 'refund', uid: 'r-1' }), { authorization: BASIC }, { actions })).result).toBe('refund_duplicate');
    expect(actions.refundOrder).toHaveBeenCalledTimes(1);
  });
});
