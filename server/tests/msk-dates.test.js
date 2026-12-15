/**
 * Время команды — московское (решение 15.12.2026): utils/msk и даты «до
 * какого дня» в CRM (промокод, срок продукта, срок оплаты заказа, фильтр
 * заказов «с / по», «сегодня»). Не зависит от пояса сервера.
 */
const msk = require('../src/utils/msk');

describe('utils/msk', () => {
  test('начало и конец дня по Москве', () => {
    expect(msk.mskDayStart('2026-12-20').toISOString()).toBe('2026-12-19T21:00:00.000Z');
    expect(msk.mskDayEnd('2026-12-20').toISOString()).toBe('2026-12-20T20:59:59.999Z');
  });

  test('неверные даты — null', () => {
    expect(msk.mskDayStart('2026-02-30')).toBeNull();
    expect(msk.mskDayEnd('20.12.2026')).toBeNull();
    expect(msk.untilEndOfMskDay('мусор')).toBeNull();
    expect(msk.untilEndOfMskDay('')).toBeNull();
  });

  test('дата по Москве: после 21:00 UTC — уже следующий день', () => {
    expect(msk.mskYmd(new Date('2026-12-20T20:59:59Z'))).toBe('2026-12-20');
    expect(msk.mskYmd(new Date('2026-12-20T21:00:00Z'))).toBe('2026-12-21');
  });

  test('сегодня по Москве', () => {
    const now = new Date('2026-12-20T22:30:00Z'); // 01:30 МСК 21.12
    expect(msk.mskTodayStart(now).toISOString()).toBe('2026-12-20T21:00:00.000Z');
    expect(msk.mskTodayEnd(now).toISOString()).toBe('2026-12-21T20:59:59.999Z');
  });

  test('untilEndOfMskDay: день — конец дня МСК, полная дата — как есть', () => {
    expect(msk.untilEndOfMskDay('2026-12-31').toISOString()).toBe('2026-12-31T20:59:59.999Z');
    expect(msk.untilEndOfMskDay('2026-12-31T10:00:00.000Z').toISOString()).toBe('2026-12-31T10:00:00.000Z');
    const d = new Date('2026-12-31T10:00:00Z');
    expect(msk.untilEndOfMskDay(d)).toBe(d);
  });
});

jest.mock('../src/crm/models/CrmPromo', () => ({}));
jest.mock('../src/crm/models/CrmOrder', () => ({ find: jest.fn(), countDocuments: jest.fn(), aggregate: jest.fn() }));
jest.mock('../src/crm/models/CrmProduct', () => ({}));
jest.mock('../src/crm/models/CrmClient', () => ({ find: jest.fn() }));
jest.mock('../src/models/Book', () => ({}));
jest.mock('../src/models/Package', () => ({}));
jest.mock('../src/models/ClubMonth', () => ({}));

describe('CRM: даты «до какого дня» — конец дня по Москве', () => {
  test('промокод «Действует до»', () => {
    const { normalize } = require('../src/crm/services/promos.service');
    expect(normalize({ until: '2026-12-31' }, { creating: false }).until.toISOString())
      .toBe('2026-12-31T20:59:59.999Z');
    // Старый формат с временем (из CRM приходит ISO полуночи) — тот же день.
    expect(normalize({ until: '2026-12-31T00:00:00.000Z' }, { creating: false }).until.toISOString())
      .toBe('2026-12-31T20:59:59.999Z');
    expect(normalize({ until: null }, { creating: false }).until).toBeNull();
    expect(() => normalize({ until: 'мусор' }, { creating: false })).toThrow('Срок: неверная дата');
  });

  test('срок продукта «до даты»', () => {
    const { normalizeInput } = require('../src/crm/services/products.service');
    const out = normalizeInput({ term: { mode: 'date', date: '2027-01-15' } }, {});
    expect(out.term.date.toISOString()).toBe('2027-01-15T20:59:59.999Z');
  });

  test('фильтр заказов «с / по» — московские сутки', async () => {
    const { buildBaseMatch } = require('../src/crm/services/order-list.service');
    const m = await buildBaseMatch({ from: '2026-12-01', to: '2026-12-15' });
    const json = JSON.stringify(m);
    expect(json).toContain('2026-11-30T21:00:00.000Z');
    expect(json).toContain('2026-12-15T20:59:59.999Z');
  });
});
