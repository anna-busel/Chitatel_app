/**
 * CRM E1: продукты — подписи, подсказки App Store (L8), нормализация формы,
 * создание/правка/архив, «Продавать отдельно». БД не нужна: модели подменены.
 */

const CrmProduct = require('../src/crm/models/CrmProduct');
const CrmOrder = require('../src/crm/models/CrmOrder');
const Book = require('../src/models/Book');
const Package = require('../src/models/Package');
const ClubMonth = require('../src/models/ClubMonth');
const svc = require('../src/crm/services/products.service');

const lean = (v) => ({ lean: () => Promise.resolve(v) });
const chain = (v) => {
  const c = {};
  ['select', 'sort', 'limit', 'populate'].forEach((m) => {
    c[m] = () => c;
  });
  c.lean = () => Promise.resolve(v);
  return c;
};

const BOOKS = [
  { bookSlug: 'igrok', title: 'Игрок', appleProductId: 'book.igrok' },
  { bookSlug: 'grezy', title: 'Грёзы об Эдеме', appleProductId: null },
];
const PACKS = [
  { packageSlug: 'facultativ_foreign', title: 'Зарубежная классика', appleProductId: 'package.facultativ_foreign', bookSlugs: ['igrok'] },
];
const ctx = {
  books: new Map(BOOKS.map((b) => [b.bookSlug, b])),
  packages: new Map(PACKS.map((p) => [p.packageSlug, p])),
};

const mockCatalog = () => {
  jest.spyOn(Book, 'find').mockReturnValue(chain(BOOKS));
  jest.spyOn(Package, 'find').mockReturnValue(chain(PACKS));
};

afterEach(() => {
  jest.restoreAllMocks();
});

describe('подписи', () => {
  test('что открывает', () => {
    expect(svc.grantText({ grant: { type: 'month' } })).toBe('Клуб: месяц оплаты');
    expect(svc.grantText({ grant: { type: 'months', months: ['2026-12', '2027-1'] } })).toBe('Клуб: дек 2026, янв 2027');
    expect(svc.grantText({ grant: { type: 'book', bookSlugs: ['igrok'] } }, ctx)).toBe('Разбор: Игрок');
    expect(svc.grantText({ grant: { type: 'pack', packageSlug: 'facultativ_foreign' } }, ctx)).toBe('Пакет: Зарубежная классика');
    expect(svc.grantText({ grant: { type: 'deposit', deposit: 280 } })).toBe('Баланс +280 BYN');
    expect(svc.grantText({ grant: { type: 'none' }, tgLink: 'https://t.me/+x' })).toBe('Вне приложения · Telegram-канал');
  });

  test('срок', () => {
    expect(svc.termText({ grant: { type: 'book' }, term: { mode: 'forever' } })).toBe('навсегда');
    expect(svc.termText({ grant: { type: 'book' }, term: { mode: 'months', n: 3 } })).toBe('3 мес. с оплаты');
    expect(svc.termText({ grant: { type: 'none' }, term: { mode: 'date', date: '2026-12-31T23:59:59Z' } })).toBe('до 31.12.2026');
    expect(svc.termText({ grant: { type: 'year' } })).toBe('12 месяцев');
  });

  test('L8: разбор без App Store — подсказка завести', () => {
    const w = svc.productWarnings({ price: 140, grant: { type: 'book', bookSlugs: ['grezy'] } }, ctx);
    expect(w).toEqual(['«Грёзы об Эдеме» не продаётся в App Store — завести']);
    expect(svc.productWarnings({ price: 140, grant: { type: 'book', bookSlugs: ['igrok'] } }, ctx)).toEqual([]);
  });

  test('чипы: архив отдельно, «нужно уточнить» по подсказкам', () => {
    const row = { cat: 'content', archived: false, warnings: ['x'] };
    expect(svc.passChip(row, 'all')).toBe(true);
    expect(svc.passChip(row, 'ask')).toBe(true);
    expect(svc.passChip(row, 'club')).toBe(false);
    expect(svc.passChip({ ...row, archived: true }, 'all')).toBe(false);
    expect(svc.passChip({ ...row, archived: true }, 'off')).toBe(true);
  });
});

describe('нормализация формы', () => {
  test('ссылка на канал: t.me без протокола → https, чужой домен — ошибка', () => {
    expect(svc.normTgLink('t.me/+pc45tQBFH6RmMzli')).toBe('https://t.me/+pc45tQBFH6RmMzli');
    expect(svc.normTgLink('  ')).toBeNull();
    expect(() => svc.normTgLink('https://example.com/x')).toThrow('t.me');
  });

  test('адрес страницы: только латиница, цифры, дефис', () => {
    expect(svc.normalizeInput({ slug: 'Club-Month' }, ctx).slug).toBe('club-month');
    expect(() => svc.normalizeInput({ slug: 'клуб' }, ctx)).toThrow('Адрес страницы');
    expect(() => svc.normalizeInput({ slug: '-x' }, ctx)).toThrow('Адрес страницы');
  });

  test('цены в рублях и долларах (E6): копейки округляются, пусто — нет цены, ноль — ошибка', () => {
    expect(svc.normalizeInput({ altPrices: { RUB: 2800.004, USD: null } }, ctx).altPrices).toEqual({ RUB: 2800, USD: null });
    expect(svc.normalizeInput({ altPrices: {} }, ctx).altPrices).toEqual({ RUB: null, USD: null });
    expect(() => svc.normalizeInput({ altPrices: { USD: 0 } }, ctx)).toThrow('Цена в USD');
  });

  test('разбор должен быть в приложении; пакет — существовать', () => {
    expect(svc.normalizeInput({ grant: { type: 'book', bookSlugs: ['igrok', 'igrok'] } }, ctx).grant.bookSlugs).toEqual(['igrok']);
    expect(() => svc.normalizeInput({ grant: { type: 'book', bookSlugs: ['net'] } }, ctx)).toThrow('Нет в приложении');
    expect(() => svc.normalizeInput({ grant: { type: 'pack', packageSlug: 'net' } }, ctx)).toThrow('не найден');
    expect(() => svc.normalizeInput({ grant: { type: 'book', bookSlugs: [] } }, ctx)).toThrow('хотя бы один');
  });

  test('месяцы сезона: нормализуются и сортируются', () => {
    const g = svc.normalizeInput({ grant: { type: 'months', months: ['2027-02', '2026-12', '2027-1'] } }, ctx).grant;
    expect(g.months).toEqual(['2026-12', '2027-1', '2027-2']);
    expect(() => svc.normalizeInput({ grant: { type: 'months', months: ['2026-13'] } }, ctx)).toThrow('ГГГГ-М');
  });

  test('срок: дата до конца дня, месяцы 1–60', () => {
    const t = svc.normalizeInput({ term: { mode: 'date', date: '2026-12-31' } }, ctx).term;
    // До конца дня по Москве (15.12.2026).
    expect(t.date.toISOString()).toBe('2026-12-31T20:59:59.999Z');
    expect(() => svc.normalizeInput({ term: { mode: 'months', n: 0 } }, ctx)).toThrow('от 1 до 60');
  });

  test('баланс только в BYN', () => {
    expect(() => svc.checkConsistency({ name: 'x', slug: 'x', price: null, cur: 'USD', grant: { type: 'deposit' } }))
      .toThrow('BYN');
  });
});

describe('создание и правка', () => {
  test('создаёт продукт и возвращает карточку со ссылкой на оплату', async () => {
    mockCatalog();
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(null));
    const create = jest.spyOn(CrmProduct, 'create').mockImplementation(async (d) => ({ _id: '64a000000000000000000001', ...d }));
    const card = await svc.createProduct({
      name: 'Разбор «Игрок»',
      slug: 'igrok',
      cat: 'content',
      price: 120,
      grant: { type: 'book', bookSlugs: ['igrok'] },
      tgLink: 't.me/+7O8xR395R3JkY2My',
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toMatchObject({ cur: 'BYN', active: true, tgLink: 'https://t.me/+7O8xR395R3JkY2My' });
    expect(card.payUrl).toBe('https://pay.chitatel.app/igrok');
    expect(card.grantText).toBe('Разбор: Игрок');
    expect(card.warnings).toEqual([]);
  });

  test('занятый адрес — 409 с названием продукта', async () => {
    mockCatalog();
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain({ _id: 'x', name: 'Клуб · месяц' }));
    const create = jest.spyOn(CrmProduct, 'create');
    await expect(svc.createProduct({ name: 'Новый', slug: 'club-month', cat: 'club' }))
      .rejects.toMatchObject({ statusCode: 409 });
    expect(create).not.toHaveBeenCalled();
  });

  test('правка меняет только переданные поля', async () => {
    mockCatalog();
    jest.spyOn(CrmProduct, 'findById').mockReturnValue(lean({
      _id: 'p1', name: 'Старое', slug: 'old', cat: 'content', price: 100, cur: 'BYN', active: true, grant: { type: 'none' },
    }));
    const upd = jest.spyOn(CrmProduct, 'findByIdAndUpdate').mockImplementation((id, u) => lean({
      _id: 'p1', name: 'Старое', slug: 'old', cat: 'content', price: 100, cur: 'BYN', active: true, grant: { type: 'none' }, ...u.$set,
    }));
    const { card } = await svc.updateProduct('p1', { price: 140 });
    expect(upd.mock.calls[0][1]).toEqual({ $set: { price: 140 } });
    expect(card.price).toBe(140);
  });

  test('архив: active=false и дата; восстановление снимает', async () => {
    mockCatalog();
    jest.spyOn(CrmProduct, 'findById').mockReturnValue(lean({ _id: 'p1', name: 'x', slug: 'x', active: true, grant: {} }));
    const upd = jest.spyOn(CrmProduct, 'findByIdAndUpdate').mockImplementation((id, u) => lean({ _id: 'p1', name: 'x', slug: 'x', grant: {}, ...u.$set }));
    const a = await svc.setArchived('p1', true);
    expect(upd.mock.calls[0][1].$set.active).toBe(false);
    expect(a.card.archived).toBe(true);
    const r = await svc.setArchived('p1', false);
    expect(upd.mock.calls[1][1].$set).toEqual({ active: true, archivedAt: null });
    expect(r.card.archived).toBe(false);
  });
});

describe('список', () => {
  test('счётчики по чипам и продажи', async () => {
    mockCatalog();
    jest.spyOn(CrmProduct, 'find').mockReturnValue(chain([
      { _id: 'a', name: 'Клуб · месяц', slug: 'club-month', cat: 'club', price: 100, cur: 'BYN', active: true, grant: { type: 'month' } },
      { _id: 'b', name: 'Разбор «Грёзы»', slug: 'grezy', cat: 'content', price: 140, cur: 'BYN', active: true, grant: { type: 'book', bookSlugs: ['grezy'] } },
      { _id: 'c', name: 'Старый сезон', slug: 'autumn', cat: 'club', price: 220, cur: 'BYN', active: false, archivedAt: new Date(), grant: { type: 'months', months: ['2026-9'] } },
    ]));
    jest.spyOn(CrmOrder, 'aggregate').mockResolvedValue([{ _id: 'a', n: 7 }]);
    const r = await svc.listProducts({ chip: 'all' });
    expect(r.counts).toMatchObject({ all: 2, club: 1, content: 1, ask: 1, off: 1 });
    expect(r.items.find((i) => i.id === 'a').sold).toBe(7);
    expect(r.items.find((i) => i.id === 'b').ask).toMatch('App Store');
  });
});

describe('«Продавать отдельно» разбор месяца', () => {
  test('текущий месяц — отказ', async () => {
    const { year, month } = svc.currentMonthPair();
    jest.spyOn(ClubMonth, 'findById').mockReturnValue(chain({ year, month, bookId: { title: 'X', bookSlug: 'igrok' } }));
    await expect(svc.sellMonth({ clubMonthId: '64a000000000000000000001' })).rejects.toThrow('после окончания месяца');
  });

  test('прошедший месяц — продукт-разбор навсегда, цена 140 по умолчанию', async () => {
    mockCatalog();
    jest.spyOn(ClubMonth, 'findById').mockReturnValue(chain({ year: 2020, month: 1, bookId: { title: 'Игрок', bookSlug: 'igrok', appleProductId: 'book.igrok' } }));
    jest.spyOn(CrmProduct, 'findOne').mockReturnValue(chain(null));
    const create = jest.spyOn(CrmProduct, 'create').mockImplementation(async (d) => ({ _id: 'n1', ...d }));
    const card = await svc.sellMonth({ clubMonthId: '64a000000000000000000001' });
    expect(create.mock.calls[0][0]).toMatchObject({
      slug: 'razbor-igrok',
      price: 140,
      sellSeparately: true,
      grant: { type: 'book', bookSlugs: ['igrok'] },
      appleProductId: 'book.igrok',
    });
    expect(card.name).toBe('Разбор «Игрок»');
  });
});

describe('начальный каталог (crm-seed-products)', () => {
  const data = require('../src/scripts/data/crm-products.json');
  const { seedProducts } = require('../src/scripts/crm-seed-products');

  test('в файле: уникальные адреса, цены разборов 120–240, у разборов есть каналы', () => {
    const slugs = data.products.map((p) => p.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    const books = data.products.filter((p) => p.grant.type === 'book');
    expect(books.length).toBe(54);
    books.forEach((b) => {
      expect([120, 140, 200, 240]).toContain(b.price);
      expect(b.tgLink).toMatch(/^https:\/\/t\.me\/\+/);
    });
    expect(data.products.filter((p) => p.grant.type === 'pack').length).toBe(9);
  });

  test('существующие пропускает, сухой прогон ничего не пишет', async () => {
    jest.spyOn(Book, 'find').mockReturnValue(chain([]));
    jest.spyOn(Package, 'find').mockReturnValue(chain([]));
    jest.spyOn(CrmProduct, 'find').mockReturnValue(chain([{ slug: 'club-month' }]));
    const create = jest.spyOn(CrmProduct, 'create');
    const mini = { products: [
      { name: 'Клуб', slug: 'club-month', cat: 'club', price: 100, grant: { type: 'month' } },
      { name: 'Пополнение', slug: 'balance', cat: 'card', price: null, cur: 'BYN', grant: { type: 'deposit' } },
      { name: 'Разбор', slug: 'x', cat: 'content', price: 140, grant: { type: 'book', bookSlugs: ['nope'] } },
    ] };
    const r = await seedProducts({ apply: false, data: mini, log: () => {} });
    expect(r).toMatchObject({ created: 1, exists: 1 });
    expect(r.errors[0]).toMatch('Нет в приложении');
    expect(create).not.toHaveBeenCalled();
  });
});
