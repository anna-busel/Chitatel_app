/**
 * CRM E4/E6 (30.12.2026): оплата от провайдера (bePaid, lava.top) —
 * provider-payment.service.recordProviderPayment. Доступ выдаёт access.applyOrder
 * (заглушка), статус считает order-actions.computeStatus.
 */
jest.mock('../src/config/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));
jest.mock('../src/crm/models/CrmEvent', () => ({ create: jest.fn(() => Promise.resolve({})) }));
jest.mock('../src/crm/services/access.service', () => ({ applyOrder: jest.fn(() => Promise.resolve({ action: 'granted' })) }));

const access = require('../src/crm/services/access.service');
const CrmEvent = require('../src/crm/models/CrmEvent');
const { recordProviderPayment } = require('../src/crm/services/provider-payment.service');

let order;
beforeEach(() => {
  jest.clearAllMocks();
  order = {
    _id: '64c0000000000000000000a1', num: 557, clientId: '64c0000000000000000000c1',
    price: 140, discount: 0, cur: 'BYN', status: 'new', payments: [], history: [],
    save: jest.fn(() => Promise.resolve()),
  };
});

test('платёж проводится, доступ выдаётся, повтор уведомления не задваивает', async () => {
  const r = await recordProviderPayment(order, { amount: 140, cur: 'BYN', method: 'bepaid', extId: 'tx-1' });
  expect(r.action).toBe('added');
  expect(order.status).toBe('paid');
  expect(order.payments).toHaveLength(1);
  expect(order.payments[0]).toMatchObject({ amount: 140, cur: 'BYN', method: 'bepaid', extId: 'tx-1', pending: false, by: null });
  expect(order.history[0]).toMatchObject({ who: 'bePaid' });
  expect(access.applyOrder).toHaveBeenCalledWith(order, { who: 'bePaid' });
  expect(CrmEvent.create).toHaveBeenCalledWith(expect.objectContaining({ text: 'Заказ №557: оплата 140 BYN через bePaid' }));
  const again = await recordProviderPayment(order, { amount: 140, cur: 'BYN', method: 'bepaid', extId: 'tx-1' });
  expect(again.action).toBe('duplicate');
  expect(order.payments).toHaveLength(1);
  expect(access.applyOrder).toHaveBeenCalledTimes(1);
});

test('остаток после оплаты с баланса — заказ становится оплаченным', async () => {
  order.payments.push({ amount: 60, cur: 'BYN', method: 'balance', pending: false });
  order.status = 'partial';
  const r = await recordProviderPayment(order, { amount: 80, cur: 'BYN', method: 'lava', extId: 'l-1' });
  expect(r.action).toBe('added');
  expect(order.status).toBe('paid');
  expect(order.history[0].who).toBe('lava.top');
});

test('не та валюта или заказ уже оплачен — не проводится, пометка в истории', async () => {
  const r1 = await recordProviderPayment(order, { amount: 140, cur: 'USD', method: 'bepaid', extId: 'tx-3' });
  expect(r1.action).toBe('skipped');
  expect(order.payments).toHaveLength(0);
  expect(order.history[0].text).toMatch(/не проведена: валюта USD, а заказ в BYN/);
  order.status = 'paid';
  const r2 = await recordProviderPayment(order, { amount: 140, cur: 'BYN', method: 'bepaid', extId: 'tx-4' });
  expect(r2.action).toBe('skipped');
  expect(access.applyOrder).not.toHaveBeenCalled();
});
