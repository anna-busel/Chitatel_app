/**
 * Личный кабинет на сайте pay.chitatel.app/me (CRM-PLAN E5a, 30.12.2026):
 * ссылка для входа на почту (ответ одинаковый, есть почта или нет; повтор
 * не чаще раза в минуту), ссылка одноразовая и на 30 минут, сессия 24 ч
 * своим scope, кабинет — баланс, история, заказы и подарки, письмо со
 * ссылками ещё раз не чаще раза в 10 минут. БД не нужна.
 */
jest.mock('../src/config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/crm/services/crm-mail.service', () => ({
  send: jest.fn(async () => ({ status: 'sent' })),
  notifyPaid: jest.fn(async () => ({ status: 'sent' })),
}));
jest.mock('../src/crm/services/products.service', () => ({
  grantText: jest.fn((p) => `Разбор: ${p.name}`),
  catalogCtx: jest.fn(async () => ({ books: new Map(), packages: new Map() })),
}));

const q = (v) => {
  const c = {};
  ['select', 'sort', 'limit'].forEach((m) => { c[m] = () => c; });
  c.lean = () => Promise.resolve(v);
  c.then = (res, rej) => Promise.resolve(v).then(res, rej);
  return c;
};

const CID = '64e000000000000000000001';
const OTHER = '64e000000000000000000002';
const PID = '64e0000000000000000000aa';
global.__ME__ = { client: null, orders: [], ops: [], sends: [] };

jest.mock('../src/crm/models/CrmClient', () => ({
  findOne: jest.fn(() => q(global.__ME__.client)),
}));
jest.mock('../src/crm/models/CrmOrder', () => ({
  find: jest.fn(() => q(global.__ME__.orders)),
  findOne: jest.fn((f) => Promise.resolve(global.__ME__.orders.find((o) => o.num === f.num) || null)),
}));
jest.mock('../src/crm/models/CrmProduct', () => ({
  find: jest.fn(() => q([{ _id: '64e0000000000000000000aa', name: '4000 недель', grant: { type: 'book' } }])),
}));
jest.mock('../src/crm/models/CrmBalanceOp', () => ({ find: jest.fn(() => q(global.__ME__.ops)) }));
jest.mock('../src/crm/models/CrmSend', () => ({
  find: jest.fn(() => q(global.__ME__.sends)),
  findOne: jest.fn(() => q(global.__ME__.sends[global.__ME__.sends.length - 1] || null)),
}));

const jwt = require('jsonwebtoken');
const express = require('express');
const mail = require('../src/crm/services/crm-mail.service');
const { crmJwt } = require('../src/crm/services/token.service');
const svc = require('../src/crm/services/me.service');
const { errorHandler } = require('../src/middleware/error');

const linkToken = (url) => decodeURIComponent(new URL(url).searchParams.get('t'));

beforeEach(() => {
  jest.clearAllMocks();
  svc._reset();
  global.__ME__ = {
    client: { _id: CID, name: 'Ольга', primaryEmail: 'olga@mail.ru', emails: [{ email: 'olga@mail.ru' }, { email: 'o2@mail.ru' }], balance: 80 },
    orders: [],
    ops: [],
    sends: [],
  };
});

describe('ссылка для входа', () => {
  test('почта есть — письмо со ссылкой на /me, почты нет — тот же ответ без письма', async () => {
    const r = await svc.requestLink(' Olga@Mail.ru ');
    expect(r.sent).toBe(true);
    expect(mail.send).toHaveBeenCalledTimes(1);
    const m = mail.send.mock.calls[0][0];
    expect(m.to).toBe('olga@mail.ru');
    expect(m.autoKey).toBe('me_link');
    expect(m.text).toContain('https://pay.chitatel.app/me?t=');
    global.__ME__.client = null;
    const r2 = await svc.requestLink('nobody@mail.ru');
    expect(r2).toEqual({ sent: true });
    expect(mail.send).toHaveBeenCalledTimes(1);
  });

  test('повтор на ту же почту раньше минуты — 429', async () => {
    const now = Date.now();
    await svc.requestLink('olga@mail.ru', now);
    await expect(svc.requestLink('olga@mail.ru', now + 30000)).rejects.toMatchObject({ statusCode: 429 });
    await expect(svc.requestLink('olga@mail.ru', now + 61000)).resolves.toMatchObject({ sent: true });
  });

  test('неверная почта — ошибка', async () => {
    await expect(svc.requestLink('не почта')).rejects.toThrow('Проверьте почту');
  });
});

describe('вход по ссылке', () => {
  test('ссылка даёт сессию, второй раз не открывается', async () => {
    const { devLink } = await svc.requestLink('olga@mail.ru');
    const t = linkToken(devLink);
    const { token } = svc.login(t);
    expect(svc.emailFromSession(token)).toBe('olga@mail.ru');
    expect(jwt.decode(token).scope).toBe('crm-me');
    expect(() => svc.login(t)).toThrow('уже использована');
  });

  test('чужой scope, подделка и просроченная ссылка — отказ', () => {
    const bal = jwt.sign({ scope: 'crm-pay-balance', email: 'olga@mail.ru' }, crmJwt.secret, { expiresIn: '30m' });
    expect(() => svc.login(bal)).toThrow('не подходит');
    const fake = jwt.sign({ scope: 'crm-me-link', email: 'olga@mail.ru', jti: 'x' }, 'wrong-secret', { expiresIn: '30m' });
    expect(() => svc.login(fake)).toThrow('не подходит');
    const old = jwt.sign({ scope: 'crm-me-link', email: 'olga@mail.ru', jti: 'y', exp: Math.floor(Date.now() / 1000) - 10 }, crmJwt.secret);
    expect(() => svc.login(old)).toThrow('устарела');
  });

  test('сессия кабинета не принимает ссылку и токен CRM', () => {
    const link = jwt.sign({ scope: 'crm-me-link', email: 'olga@mail.ru', jti: 'z' }, crmJwt.secret, { expiresIn: '30m' });
    expect(svc.emailFromSession(link)).toBeNull();
    const crm = jwt.sign({ scope: 'crm', sub: 'm1' }, crmJwt.secret, { expiresIn: '15m' });
    expect(svc.emailFromSession(crm)).toBeNull();
  });
});

describe('кабинет', () => {
  test('баланс, история, заказы: что открыто, ссылка на оплату, подарок, покупка в сторе', async () => {
    const now = Date.now();
    global.__ME__.ops = [{ at: new Date(), amount: 200, reason: 'Пополнение' }, { at: new Date(), amount: -120, reason: 'Оплата заказа №560' }];
    global.__ME__.orders = [
      { _id: 'o1', num: 560, clientId: CID, productId: PID, price: 140, discount: 0, cur: 'BYN', status: 'paid', source: 'site', payments: [{ amount: 140 }], createdAt: new Date() },
      { _id: 'o2', num: 561, clientId: CID, productId: PID, price: 140, discount: 0, cur: 'BYN', status: 'new', source: 'manual', payToken: 'tok1234567890abcdef', payments: [] },
      { _id: 'o3', num: 562, clientId: OTHER, productId: PID, price: 140, discount: 0, cur: 'BYN', status: 'paid', source: 'site', gift: { recipientClientId: CID, email: 'olga@mail.ru' }, payments: [{ amount: 140 }] },
      { _id: 'o4', num: 563, clientId: CID, productId: null, productTitle: 'club.basic.monthly', price: 27.99, cur: 'USD', status: 'paid', source: 'app_store', purchaseId: 'p1', payments: [{ amount: 27.99 }] },
    ];
    global.__ME__.sends = [{ orderId: 'o1', at: new Date(now - 60000) }];
    const d = await svc.overview('olga@mail.ru', now);
    expect(d).toMatchObject({ name: 'Ольга', balance: 80, balanceUrl: 'https://pay.chitatel.app/balance', emails: ['olga@mail.ru', 'o2@mail.ru'] });
    expect(d.ops).toHaveLength(2);
    const [o1, o2, o3, o4] = d.orders;
    expect(o1).toMatchObject({ num: 560, name: '4000 недель', opens: 'Разбор: 4000 недель', statusText: 'Оплачен', canResend: false, payUrl: null });
    expect(o2).toMatchObject({ statusText: 'Не оплачен', payUrl: 'https://pay.chitatel.app/o/561?k=tok1234567890abcdef', canResend: false });
    expect(o3).toMatchObject({ gift: { from: true }, canResend: true });
    expect(o4).toMatchObject({ store: 'App Store', name: 'club.basic.monthly', canResend: false, payUrl: null });
    const CrmOrder = require('../src/crm/models/CrmOrder');
    expect(CrmOrder.find.mock.calls[0][0].status).toEqual({ $ne: 'fake' });
  });

  test('нет такой клиентки — 404', async () => {
    global.__ME__.client = null;
    await expect(svc.overview('olga@mail.ru')).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('письмо со ссылками ещё раз', () => {
  const paid = () => ({ _id: 'o1', num: 560, clientId: CID, productId: PID, status: 'paid', source: 'site', payments: [] });

  test('оплаченный свой заказ — письмо уходит с force', async () => {
    global.__ME__.orders = [paid()];
    const r = await svc.resendLetter('olga@mail.ru', '560');
    expect(r).toEqual({ sent: true, to: 'olga@mail.ru' });
    expect(mail.notifyPaid).toHaveBeenCalledWith(global.__ME__.orders[0], { force: true });
  });

  test('раньше 10 минут после прошлого письма — 429', async () => {
    global.__ME__.orders = [paid()];
    global.__ME__.sends = [{ orderId: 'o1', at: new Date(Date.now() - 5 * 60000) }];
    await expect(svc.resendLetter('olga@mail.ru', 560)).rejects.toMatchObject({ statusCode: 429 });
    expect(mail.notifyPaid).not.toHaveBeenCalled();
  });

  test('чужой или неоплаченный заказ, покупка в сторе — отказ', async () => {
    await expect(svc.resendLetter('olga@mail.ru', 999)).rejects.toMatchObject({ statusCode: 404 });
    global.__ME__.orders = [{ ...paid(), status: 'new' }];
    await expect(svc.resendLetter('olga@mail.ru', 560)).rejects.toThrow('после оплаты');
    global.__ME__.orders = [{ ...paid(), source: 'app_store', purchaseId: 'p1' }];
    await expect(svc.resendLetter('olga@mail.ru', 560)).rejects.toThrow('в приложении');
  });

  test('письмо не ушло — 503', async () => {
    global.__ME__.orders = [paid()];
    mail.notifyPaid.mockResolvedValueOnce({ status: 'skipped' });
    await expect(svc.resendLetter('olga@mail.ru', 560)).rejects.toMatchObject({ statusCode: 503 });
  });
});

describe('роуты', () => {
  let server;
  let base;
  beforeAll((done) => {
    const app = express();
    app.use(express.json());
    app.use('/api/pay/me', require('../src/crm/routes/me'));
    app.use(errorHandler);
    server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; done(); });
  });
  afterAll((done) => { server.close(done); });

  test('без сессии — 401, по ссылке — вход и кабинет', async () => {
    expect((await fetch(`${base}/api/pay/me`)).status).toBe(401);
    const link = await fetch(`${base}/api/pay/me/link`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'olga@mail.ru' }) }).then((r) => r.json());
    const t = linkToken(link.data.devLink);
    const login = await fetch(`${base}/api/pay/me/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t }) }).then((r) => r.json());
    const r = await fetch(`${base}/api/pay/me`, { headers: { Authorization: `Bearer ${login.data.token}` } });
    expect(r.status).toBe(200);
    expect((await r.json()).data.name).toBe('Ольга');
  });
});
