/**
 * CRM E3: страницы оплаты — публичные данные без внутренних полей,
 * оформление заказа (только когда способ подключён), счёт менеджера по ключу,
 * отдача страницы на pay.chitatel.app со строгим CSP.
 */
const express = require('express');
const CrmProduct = require('../src/crm/models/CrmProduct');
const CrmOrder = require('../src/crm/models/CrmOrder');
const CrmClient = require('../src/crm/models/CrmClient');
const CrmCounter = require('../src/crm/models/CrmCounter');
const CrmEvent = require('../src/crm/models/CrmEvent');
const CrmPromo = require('../src/crm/models/CrmPromo');
const CrmSettings = require('../src/crm/models/CrmSettings');
const crmMail = require('../src/crm/services/crm-mail.service');
const Book = require('../src/models/Book');
const Package = require('../src/models/Package');
const providers = require('../src/crm/services/pay-providers');
const svc = require('../src/crm/services/pay.service');
// 10.12 (E7): «Перевод» подключён, когда в настройках CRM есть включённая карта
// с реквизитами. Исходные функции сохраняем, тесты ниже их подменяют.
const TRANSFER = { start: providers.METHODS.transfer.start, configured: providers.METHODS.transfer.configured };
const LAVA = { start: providers.METHODS.lava.start, configured: providers.METHODS.lava.configured };
const { errorHandler } = require('../src/middleware/error');

const chain = (v) => {
  const c = {};
  ['select', 'sort', 'limit', 'populate'].forEach((m) => { c[m] = () => c; });
  c.lean = () => Promise.resolve(v);
  c.then = (res, rej) => Promise.resolve(v).then(res, rej);
  return c;
};

// Настройки CRM по умолчанию: карт нет — перевод не подключён.
let SETTINGS = { key: 'main', transferCards: [] };
const CARD_BYN = { name: 'МТБанк ··2310 · BYN', cur: 'BYN', details: 'МТБанк, карта 1111 2222 3333 2310', active: true };
const CARD_USD = { name: 'Bank of Georgia ··7347 · USD', cur: 'USD', details: 'IBAN GE00TEST', active: true };

const PRODUCT = {
  _id: '64a000000000000000000001',
  name: 'Разбор «Игрок»',
  slug: 'razbor-igrok',
  cat: 'content',
  price: 120,
  cur: 'BYN',
  active: true,
  archivedAt: null,
  desc: 'Откровения о зависимости\nДоступ навсегда',
  letter: 'внутренний текст письма',
  ask: 'заметка команды',
  appleProductId: 'book.igrok',
  tgLink: 'https://t.me/+secret',
  grant: { type: 'book', bookSlugs: ['igrok'] },
};

let server;
let baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/pay', require('../src/crm/routes/pay'));
  app.use(errorHandler);
  server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.close(done); });

beforeEach(() => {
  jest.spyOn(Book, 'find').mockReturnValue(chain([{ bookSlug: 'igrok', title: 'Игрок', appleProductId: 'book.igrok' }]));
  jest.spyOn(Package, 'find').mockReturnValue(chain([]));
  jest.spyOn(CrmEvent, 'create').mockResolvedValue({});
  jest.spyOn(CrmSettings, 'findOne').mockImplementation(() => chain(SETTINGS));
});
afterEach(() => {
  jest.restoreAllMocks();
  providers.METHODS.transfer.start = TRANSFER.start;
  providers.METHODS.transfer.configured = TRANSFER.configured;
  providers.METHODS.lava.start = LAVA.start;
  providers.METHODS.lava.configured = LAVA.configured;
  SETTINGS = { key: 'main', transferCards: [] };
});

const call = async (method, p, body) => {
  const res = await fetch(baseUrl + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
};

describe('страница продукта', () => {
  test('отдаёт только публичное: без письма, заметок, сторов и канала', async () => {
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(PRODUCT));
    const r = await call('GET', '/api/pay/razbor-igrok');
    expect(r.status).toBe(200);
    const d = r.body.data;
    expect(d).toMatchObject({ name: 'Разбор «Игрок»', price: 120, cur: 'BYN', grant: 'Разбор: Игрок', inApp: true, sellable: true });
    expect(d.desc).toEqual(['Откровения о зависимости', 'Доступ навсегда']);
    const raw = JSON.stringify(d);
    ['внутренний текст', 'заметка команды', 'book.igrok', 't.me/+secret'].forEach((s) => expect(raw).not.toContain(s));
    expect(d.legal.offerUrl).toBe('https://bebusel.info/oferta');
    expect(d.methods).toEqual([]);
  });

  test('архивный или неизвестный — 404', async () => {
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(null));
    expect((await call('GET', '/api/pay/net-takogo')).status).toBe(404);
  });

  test('цена по договорённости — нельзя купить со страницы', async () => {
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain({ ...PRODUCT, price: null, grant: { type: 'none' } }));
    expect((await call('GET', '/api/pay/mentoring')).body.data.sellable).toBe(false);
  });
});

describe('оформление', () => {
  const body = { slug: 'razbor-igrok', email: 'Olga@Mail.ru', method: 'transfer', consent: true };

  test('способ не подключён — заказ не создаётся', async () => {
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(PRODUCT));
    const create = jest.spyOn(CrmOrder, 'create');
    const r = await call('POST', '/api/pay/checkout', body);
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch('откроется в ближайшие дни');
    expect(create).not.toHaveBeenCalled();
  });

  test('способ подключён — заказ «Сайт», ключ счёта, согласие на письма', async () => {
    providers.METHODS.transfer.configured = () => true;
    providers.METHODS.transfer.start = jest.fn(async () => ({ type: 'transfer', text: 'Реквизиты придут письмом' }));
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(PRODUCT));
    const client = { _id: 'c1', name: '', appUserId: 'u1', save: jest.fn(async () => {}) };
    jest.spyOn(CrmClient, 'findOne').mockResolvedValue(client);
    jest.spyOn(CrmCounter, 'nextOrderNum').mockResolvedValue(15100);
    const create = jest.spyOn(CrmOrder, 'create').mockImplementation(async (d) => d);
    const r = await call('POST', '/api/pay/checkout', body);
    expect(r.status).toBe(201);
    expect(r.body.data).toEqual({ orderNum: 15100, next: { type: 'transfer', text: 'Реквизиты придут письмом' } });
    const doc = create.mock.calls[0][0];
    expect(doc).toMatchObject({ num: 15100, source: 'site', status: 'new', price: 120, discount: 0, managerId: null });
    expect(doc.payToken).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(client.marketingOptIn).toBeInstanceOf(Date);
    expect(client.save).toHaveBeenCalled();
  });

  test('промокод на странице: скидка считается сервером', async () => {
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(PRODUCT));
    jest.spyOn(CrmPromo, 'findOne').mockReturnValue(chain({ _id: 'pr', code: 'WINTER15', type: '%', value: 15, scope: 'content', active: true, used: 0 }));
    const r = await call('POST', '/api/pay/quote', { slug: 'razbor-igrok', code: 'winter15' });
    expect(r.body.data).toEqual({ price: 120, discount: 18, total: 102, cur: 'BYN', code: 'WINTER15' });
  });

  test('пополнение баланса: сумма в пределах', async () => {
    const topup = { ...PRODUCT, slug: 'balance', price: null, grant: { type: 'deposit' } };
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(topup));
    const r = await call('POST', '/api/pay/quote', { slug: 'balance', amount: '5' });
    expect(r.status).toBe(400);
    const ok = await call('POST', '/api/pay/quote', { slug: 'balance', amount: '300,5' });
    expect(ok.body.data.total).toBe(300.5);
  });

  test('подарок на свою же почту — отказ', async () => {
    providers.METHODS.transfer.configured = () => true;
    providers.METHODS.transfer.start = jest.fn();
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain({ ...PRODUCT, cat: 'club', grant: { type: 'month' } }));
    const r = await call('POST', '/api/pay/checkout', { ...body, gift: { email: 'olga@mail.ru', name: 'Оля' } });
    expect(r.body.error.message).toMatch('совпадает');
  });

  test('E10: подарить можно только участие в клубе', async () => {
    providers.METHODS.transfer.configured = () => true;
    providers.METHODS.transfer.start = jest.fn();
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(PRODUCT));
    const page = (await call('GET', '/api/pay/razbor-igrok')).body.data;
    expect(page.giftAllowed).toBe(false);
    expect(page.gift).toBeNull();
    const r = await call('POST', '/api/pay/checkout', { ...body, gift: { email: 'friend@mail.ru', name: 'Аня' } });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch('участие в клубе');
  });
});

describe('цены в рублях и долларах для lava.top (E6)', () => {
  const ALT = { ...PRODUCT, altPrices: { RUB: 2800, USD: 34 } };
  const lavaOn = () => {
    providers.METHODS.lava.configured = () => true;
    providers.METHODS.lava.start = jest.fn(async () => ({ type: 'redirect', url: 'https://app.lava.top/pay/1' }));
    providers.METHODS.transfer.configured = () => true;
    providers.METHODS.transfer.start = jest.fn(async () => ({ type: 'transfer', text: 'Реквизиты' }));
  };

  test('на странице у lava — цены в ₽ и $, у перевода — цена продукта', async () => {
    lavaOn();
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(ALT));
    const d = (await call('GET', '/api/pay/razbor-igrok')).body.data;
    const lava = d.methods.find((m) => m.id === 'lava');
    const tr = d.methods.find((m) => m.id === 'transfer');
    expect(lava.prices).toEqual([{ cur: 'RUB', price: 2800 }, { cur: 'USD', price: 34 }]);
    expect(tr.prices).toEqual([{ cur: 'BYN', price: 120 }]);
  });

  test('без цен в ₽ и $ продукт в BYN — lava на странице нет', async () => {
    lavaOn();
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(PRODUCT));
    const d = (await call('GET', '/api/pay/razbor-igrok')).body.data;
    expect(d.methods.map((m) => m.id)).toEqual(['transfer']);
  });

  test('оплата в рублях — заказ в RUB по цене продукта, счёт lava', async () => {
    lavaOn();
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(ALT));
    jest.spyOn(CrmClient, 'findOne').mockResolvedValue({ _id: 'c1', name: '', appUserId: 'u1', save: jest.fn(async () => {}) });
    jest.spyOn(CrmCounter, 'nextOrderNum').mockResolvedValue(15200);
    const create = jest.spyOn(CrmOrder, 'create').mockImplementation(async (d) => d);
    const r = await call('POST', '/api/pay/checkout', { slug: 'razbor-igrok', email: 'r@mail.ru', method: 'lava', cur: 'RUB' });
    expect(r.status).toBe(201);
    expect(r.body.data.next).toEqual({ type: 'redirect', url: 'https://app.lava.top/pay/1' });
    expect(create.mock.calls[0][0]).toMatchObject({ price: 2800, cur: 'RUB' });
    expect(providers.METHODS.lava.start.mock.calls[0][1].left).toBe(2800);
  });

  test('lava в BYN или перевод в рублях — отказ, заказ не создаётся', async () => {
    lavaOn();
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(ALT));
    const create = jest.spyOn(CrmOrder, 'create');
    const r1 = await call('POST', '/api/pay/checkout', { slug: 'razbor-igrok', email: 'r@mail.ru', method: 'lava', cur: 'BYN' });
    expect(r1.status).toBe(400);
    expect(r1.body.error.message).toMatch('нельзя оплатить в BYN');
    const r2 = await call('POST', '/api/pay/checkout', { slug: 'razbor-igrok', email: 'r@mail.ru', method: 'transfer', cur: 'RUB' });
    expect(r2.status).toBe(400);
    const r3 = await call('POST', '/api/pay/checkout', { slug: 'razbor-igrok', email: 'r@mail.ru', method: 'lava', cur: 'EUR' });
    expect(r3.body.error.message).toMatch('Цены в EUR');
    expect(create).not.toHaveBeenCalled();
  });

  test('промокод: процент — от цены в рублях, сумма — только в валюте продукта', async () => {
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(ALT));
    jest.spyOn(CrmPromo, 'findOne').mockReturnValue(chain({ _id: 'pr', code: 'WINTER15', type: '%', value: 15, scope: 'all', active: true, used: 0 }));
    const q = (await call('POST', '/api/pay/quote', { slug: 'razbor-igrok', code: 'winter15', cur: 'RUB' })).body.data;
    expect(q).toMatchObject({ price: 2800, discount: 420, total: 2380, cur: 'RUB' });
    CrmPromo.findOne.mockReturnValue(chain({ _id: 'pr2', code: 'MINUS20', type: 'sum', value: 20, scope: 'all', active: true, used: 0 }));
    const r = await call('POST', '/api/pay/quote', { slug: 'razbor-igrok', code: 'minus20', cur: 'RUB' });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch('действует при оплате в BYN');
  });
});

describe('перевод на карту (E7)', () => {
  test('без включённой карты способа «Перевод» на странице нет', async () => {
    SETTINGS = { key: 'main', transferCards: [{ ...CARD_BYN, active: false }, { ...CARD_USD, details: '  ' }] };
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(PRODUCT));
    const r = await call('GET', '/api/pay/razbor-igrok');
    expect(r.body.data.methods).toEqual([]);
  });

  test('включённая карта с реквизитами — способ «Перевод» на странице', async () => {
    SETTINGS = { key: 'main', transferCards: [CARD_BYN] };
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(PRODUCT));
    const r = await call('GET', '/api/pay/razbor-igrok');
    expect(r.body.data.methods.map((m) => m.id)).toEqual(['transfer']);
    // Реквизиты на странице продукта не раскрываются — только после заказа.
    expect(JSON.stringify(r.body.data)).not.toContain('2310');
  });

  test('реквизиты карты в валюте заказа, остаток к оплате, письмо с реквизитами', async () => {
    SETTINGS = { key: 'main', transferCards: [CARD_BYN, CARD_USD] };
    const mail = jest.spyOn(crmMail, 'sendTransferDetails').mockResolvedValue({ status: 'sent' });
    const order = { num: 15101, cur: 'USD', price: 100, discount: 10, payments: [{ amount: 20, pending: false }, { amount: 50, pending: true }] };
    const next = await TRANSFER.start(order);
    expect(next).toMatchObject({ type: 'transfer', amount: 70, cur: 'USD', mail: 'sent' });
    expect(next.cards).toEqual([{ name: CARD_USD.name, cur: 'USD', details: 'IBAN GE00TEST' }]);
    expect(next.text).toContain('70 USD');
    expect(mail).toHaveBeenCalledWith(order, expect.objectContaining({ amount: 70, cur: 'USD' }));
  });

  test('нет карты в валюте заказа — показываются остальные включённые', async () => {
    SETTINGS = { key: 'main', transferCards: [CARD_BYN] };
    jest.spyOn(crmMail, 'sendTransferDetails').mockResolvedValue({ status: 'sent' });
    const next = await TRANSFER.start({ num: 1, cur: 'RUB', price: 3000, discount: 0, payments: [] });
    expect(next.cards.map((c) => c.cur)).toEqual(['BYN']);
  });

  test('письмо не ушло — реквизиты на странице всё равно есть', async () => {
    SETTINGS = { key: 'main', transferCards: [CARD_BYN] };
    jest.spyOn(crmMail, 'sendTransferDetails').mockRejectedValue(new Error('smtp down'));
    const next = await TRANSFER.start({ num: 2, cur: 'BYN', price: 120, discount: 0, payments: [] });
    expect(next.mail).toBe('failed');
    expect(next.cards).toHaveLength(1);
  });

  test('ни одной включённой карты — оформить перевод нельзя', async () => {
    await expect(TRANSFER.start({ num: 3, cur: 'BYN', price: 120, payments: [] })).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('счёт менеджера', () => {
  test('без правильного ключа — 404', async () => {
    jest.spyOn(CrmOrder, 'findOne').mockResolvedValue(null);
    expect((await call('GET', '/api/pay/o/15100?k=short')).status).toBe(404);
    expect((await call('GET', '/api/pay/o/15100?k=xxxxxxxxxxxxxxxxxxxxxxxx')).status).toBe(404);
  });

  test('с ключом — сумма к оплате с учётом платежей', async () => {
    jest.spyOn(CrmOrder, 'findOne').mockResolvedValue({
      num: 15100, status: 'partial', price: 300, discount: 0, cur: 'BYN', productId: PRODUCT._id,
      payments: [{ amount: 100, pending: false }],
    });
    jest.spyOn(CrmProduct, 'findById').mockReturnValue(chain(PRODUCT));
    const r = await call('GET', '/api/pay/o/15100?k=xxxxxxxxxxxxxxxxxxxxxxxx');
    expect(r.body.data).toMatchObject({ num: 15100, total: 300, left: 200, state: 'open' });
  });

  test('ссылка на оплату создаёт ключ один раз', async () => {
    const order = { num: 7, payToken: null, save: jest.fn(async () => {}) };
    const a = await svc.payLinkFor(order);
    const b = await svc.payLinkFor(order);
    expect(a).toBe(b);
    expect(a).toMatch(/^https:\/\/pay\.chitatel\.app\/o\/7\?k=/);
    expect(order.save).toHaveBeenCalledTimes(1);
  });
});

describe('страница на pay.chitatel.app', () => {
  // fetch не даёт подменить Host — обычный http.get.
  const get = (port, p, host = 'pay.chitatel.app') => new Promise((resolve, reject) => {
    require('http').get({ host: '127.0.0.1', port, path: p, headers: { Host: host } }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    }).on('error', reject);
  });

  test('отдаёт HTML со строгим CSP, корень ведёт на сайт', async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const app = require('../src/app');
    const srv = app.listen(0);
    const { port } = srv.address();
    try {
      const page = await get(port, '/razbor-igrok');
      expect(page.status).toBe(200);
      expect(page.body).toContain('/_pay/pay.js');
      const csp = page.headers['content-security-policy'];
      expect(csp).toContain("script-src 'self'");
      expect(csp).not.toContain('unsafe-inline');
      expect(csp).toContain('frame-ancestors');
      expect((await get(port, '/_pay/pay.js')).status).toBe(200);
      const root = await get(port, '/');
      expect(root.status).toBe(302);
      expect(root.headers.location).toBe('https://annabusel.org/books');
      const invoice = await get(port, '/o/15100?k=abc');
      expect(invoice.status).toBe(200);
      // Отписка: неверная ссылка — понятная страница, не JSON.
      const un = await get(port, '/unsubscribe/bad-token');
      expect(un.status).toBe(404);
      expect(un.body).toContain('Ссылка не сработала');
      // На api.chitatel.app страница не отдаётся.
      expect((await get(port, '/razbor-igrok', 'api.chitatel.app')).status).toBe(404);
    } finally {
      srv.close();
      process.env.NODE_ENV = prev;
    }
  });
});
