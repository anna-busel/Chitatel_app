/**
 * CRM E6 (30.12.2026): lava.top — счёт на любую сумму через продукт
 * «Цена по запросу через API» и уведомления. Сеть и база не нужны.
 */
jest.mock('../src/config/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));
jest.mock('../src/crm/models/CrmOrder', () => ({ findById: jest.fn(), findOne: jest.fn() }));

const CrmOrder = require('../src/crm/models/CrmOrder');
const lava = require('../src/crm/services/lava.service');

const OID = '64c0000000000000000000b2';
const PRODUCT = '6dd1d2cb-c109-46a6-8413-21615d7f06b0';
const OFFER = '11111111-2222-3333-4444-555555555555';
const KEY = 'hook-key-1234567890';

let order;
let actions;
const ok = (data, status = 200) => Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(data) });
const productsPage = { items: [
  { type: 'PRODUCT', data: { id: 'other', offers: [{ id: 'x' }] } },
  { type: 'PRODUCT', data: { id: PRODUCT, title: 'Оплата заказа', offers: [{ id: OFFER, prices: [] }] } },
], nextPage: null };

beforeEach(() => {
  jest.clearAllMocks();
  lava._resetCache();
  process.env.LAVA_API_KEY = 'api-key';
  process.env.LAVA_PRODUCT_ID = PRODUCT;
  process.env.LAVA_WEBHOOK_KEY = KEY;
  delete process.env.LAVA_OFFER_ID;
  order = { _id: OID, num: 570, cur: 'RUB', status: 'new', payToken: 'tok1234567890abcdef', price: 2800, discount: 0, payments: [], history: [], save: jest.fn(() => Promise.resolve()) };
  CrmOrder.findById.mockImplementation((id) => Promise.resolve(String(id) === OID ? order : null));
  CrmOrder.findOne.mockImplementation(() => Promise.resolve(null));
  actions = {
    recordProviderPayment: jest.fn(() => Promise.resolve({ action: 'added' })),
    refundOrder: jest.fn(() => Promise.resolve({})),
  };
});

const deps = () => ({ actions, leftOf: () => 2800 });
const hook = (body, key = KEY) => lava.handleWebhook(Buffer.from(JSON.stringify(body)), { 'x-api-key': key }, deps());

describe('configured', () => {
  test('нужны ключ API и продукт (или оффер)', () => {
    expect(lava.configured()).toBe(true);
    delete process.env.LAVA_PRODUCT_ID;
    expect(lava.configured()).toBe(false);
    process.env.LAVA_OFFER_ID = OFFER;
    expect(lava.configured()).toBe(true);
  });
});

describe('createInvoice', () => {
  test('оффер по id продукта, счёт v3 на остаток в валюте заказа, метка заказа, возврат на счёт', async () => {
    const fetchMock = jest.fn((url) => (url.includes('/api/v2/products')
      ? ok(productsPage)
      : ok({ id: 'inv-1', status: 'new', paymentUrl: 'https://app.lava.top/pay/inv-1' }, 201)));
    const r = await lava.createInvoice(order, { left: 2800, client: { primaryEmail: 'r@mail.ru' } }, fetchMock);
    expect(r).toEqual({ type: 'redirect', url: 'https://app.lava.top/pay/inv-1' });
    const [url, opts] = fetchMock.mock.calls[1];
    expect(url).toBe('https://gate.lava.top/api/v3/invoice');
    expect(opts.headers['X-Api-Key']).toBe('api-key');
    expect(JSON.parse(opts.body)).toEqual({
      email: 'r@mail.ru',
      offerId: OFFER,
      currency: 'RUB',
      amount: 2800,
      buyerLanguage: 'RU',
      clientUtm: { utm_source: 'crm', utm_content: `crm:${OID}` },
      successful_return_url: 'https://pay.chitatel.app/o/570?k=tok1234567890abcdef',
      failure_return_url: 'https://pay.chitatel.app/o/570?k=tok1234567890abcdef',
      cancel_return_url: 'https://pay.chitatel.app/o/570?k=tok1234567890abcdef',
    });
    expect(order.extRef).toBe('inv-1');
    expect(order.history[0].text).toMatch(/lava\.top: 2800 RUB/);
    // Второй счёт — оффер из памяти, без запроса продуктов.
    await lava.createInvoice(order, { left: 100, client: { primaryEmail: 'r@mail.ru' } }, fetchMock);
    expect(fetchMock.mock.calls.filter(([u]) => u.includes('/products')).length).toBe(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://gate.lava.top/api/v2/products?feedVisibility=ALL');
  });

  test('LAVA_OFFER_ID задан — продукты не запрашиваются', async () => {
    process.env.LAVA_OFFER_ID = OFFER;
    const fetchMock = jest.fn(() => ok({ id: 'inv-2', paymentUrl: 'https://p' }));
    await lava.createInvoice(order, { left: 10, client: { primaryEmail: 'r@mail.ru' } }, fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).offerId).toBe(OFFER);
  });

  test('BYN lava не берёт; ошибка lava — способ недоступен', async () => {
    const fetchMock = jest.fn((url) => (url.includes('/products') ? ok(productsPage) : ok({ error: 'bad' }, 400)));
    await expect(lava.createInvoice({ ...order, cur: 'BYN' }, { left: 10, client: { primaryEmail: 'r@mail.ru' } }, fetchMock))
      .rejects.toMatchObject({ code: 'METHOD_UNAVAILABLE' });
    await expect(lava.createInvoice(order, { left: 10, client: { primaryEmail: 'r@mail.ru' } }, fetchMock))
      .rejects.toMatchObject({ code: 'METHOD_UNAVAILABLE' });
  });

  test('продукт не найден в кабинете — способ недоступен', async () => {
    const fetchMock = jest.fn(() => ok({ items: [], nextPage: null }));
    await expect(lava.createInvoice(order, { left: 10, client: { primaryEmail: 'r@mail.ru' } }, fetchMock))
      .rejects.toMatchObject({ code: 'METHOD_UNAVAILABLE' });
  });
});

describe('handleWebhook', () => {
  const v3 = (over = {}) => ({
    version: 3,
    eventId: 'ev1',
    eventType: 'payment.success',
    createdAt: '2026-12-30T12:00:00Z',
    data: { object: {
      id: 'pi-1', type: 'ONE_TIME', status: 'COMPLETED',
      amount: { currency: 'RUB', original: 2800, total: 2800 },
      buyer: { email: 'r@mail.ru' },
      product: { id: PRODUCT, type: 'DIGITAL_PRODUCT', name: 'Оплата заказа' },
      utm: { source: 'crm', content: `crm:${OID}` },
      ...over,
    } },
  });

  test('без ключа или с чужим — 401', async () => {
    expect((await hook(v3(), 'wrong-key-1234567890')).status).toBe(401);
    expect((await lava.handleWebhook(Buffer.from('{}'), {}, deps())).status).toBe(401);
    expect(actions.recordProviderPayment).not.toHaveBeenCalled();
  });

  test('v3 payment.success — платёж lava по метке заказа', async () => {
    const r = await hook(v3());
    expect(r).toEqual({ status: 200, result: 'added' });
    expect(actions.recordProviderPayment).toHaveBeenCalledWith(order, { amount: 2800, cur: 'RUB', method: 'lava', extId: 'pi-1' });
  });

  test('сумма в копейках (в 100 раз больше остатка) — переводится в рубли', async () => {
    await hook(v3({ amount: { currency: 'RUB', total: 280000 } }));
    expect(actions.recordProviderPayment.mock.calls[0][1].amount).toBe(2800);
  });

  test('продажа другого продукта кабинета — пропускаем', async () => {
    const r = await hook(v3({ product: { id: 'other-product' }, utm: null }));
    expect(r).toEqual({ status: 200, result: 'other_product' });
    expect(actions.recordProviderPayment).not.toHaveBeenCalled();
  });

  test('нет метки — заказ по id счёта (extRef)', async () => {
    CrmOrder.findOne.mockImplementation(() => Promise.resolve(order));
    const r = await hook(v3({ utm: null }));
    expect(r.result).toBe('added');
    expect(CrmOrder.findOne.mock.calls[0][0]).toEqual({ $or: [{ extRef: 'pi-1' }, { 'payments.extId': 'pi-1' }] });
  });

  test('заказ не найден — 200 no_order', async () => {
    expect(await hook(v3({ utm: { content: 'crm:64c0000000000000000000ff' } }))).toEqual({ status: 200, result: 'no_order' });
  });

  test('payment.failed — ничего не проводим', async () => {
    const b = v3({ status: 'FAILED' });
    b.eventType = 'payment.failed';
    expect((await hook(b)).result).toBe('event_payment.failed');
    expect(actions.recordProviderPayment).not.toHaveBeenCalled();
  });

  test('прежний формат (contractId, clientUtm)', async () => {
    const r = await hook({
      eventType: 'payment.success', product: { id: PRODUCT, title: 'Оплата заказа' }, contractId: 'c-1',
      buyer: { email: 'r@mail.ru' }, amount: 2800, currency: 'RUB', status: 'completed',
      timestamp: '2026-12-30T12:00:00Z', clientUtm: { utm_source: 'crm', utm_content: `crm:${OID}` },
    });
    expect(r.result).toBe('added');
    expect(actions.recordProviderPayment).toHaveBeenCalledWith(order, { amount: 2800, cur: 'RUB', method: 'lava', extId: 'c-1' });
  });

  test('refund.success v3 — возврат заказа по id платежа', async () => {
    order.status = 'paid';
    order.payments = [{ amount: 2800, extId: 'pi-1', pending: false }];
    CrmOrder.findOne.mockImplementation(() => Promise.resolve(order));
    const r = await hook({
      version: 3, eventId: 'ev2', eventType: 'refund.success', createdAt: '2026-12-31T10:00:00Z',
      data: { object: { id: 'rf-1', paymentIntentId: 'pi-1', amount: { currency: 'RUB', total: 2800 }, product: { id: PRODUCT } } },
    });
    expect(r.result).toBe('refunded');
    expect(actions.refundOrder).toHaveBeenCalledWith(order, { amount: 2800, mode: 'money', reason: 'Возврат в lava.top (rf-1)' },
      { id: null, name: 'lava.top', role: 'owner' });
    order.status = 'refund';
    expect((await hook({ version: 3, eventType: 'refund.success', data: { object: { id: 'rf-1', paymentIntentId: 'pi-1', product: { id: PRODUCT } } } })).result)
      .toBe('refund_duplicate');
  });
});
