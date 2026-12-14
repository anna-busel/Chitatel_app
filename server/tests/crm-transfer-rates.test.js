/**
 * Настройки CRM: карты для переводов (E7) и курсы валют (E8), 10.12.2026.
 * Карта видна на странице оплаты, только если включена и с реквизитами;
 * названия карт — список, из которого менеджер выбирает карту зачисления.
 * Курсы USD/RUB/EUR/GEL к BYN вводятся вручную; пока курс не задан, сумма в
 * этой валюте в BYN считается как 0 (в таблицах) или null (в карточке).
 *
 * Переписано 14.12.2026: прежняя версия файла пропала вместе с рабочей копией.
 */
jest.mock('../src/crm/models/CrmSettings', () => ({
  findOne: jest.fn(),
  findOneAndUpdate: jest.fn(),
  updateOne: jest.fn(async () => ({})),
}));

const CrmSettings = require('../src/crm/models/CrmSettings');
const s = require('../src/crm/services/settings.service');
const { toByn, toBynExpr } = require('../src/crm/services/view.helpers');

const lean = (v) => ({ lean: () => Promise.resolve(v) });
const NOW = new Date('2026-12-15T10:00:00Z');
const CARD = { name: 'МТБанк ··2310 · BYN', cur: 'BYN', details: 'Карта 1111 2222 3333 2310', active: true };

beforeEach(() => {
  jest.clearAllMocks();
  CrmSettings.findOne.mockReturnValue(lean({ key: 'main', transferCards: [], rates: { USD: 2.95, RUB: null } }));
  // Как MongoDB: 'rates.USD' пишет в rates.USD, остальные курсы остаются.
  CrmSettings.findOneAndUpdate.mockImplementation((_f, { $set }) => {
    const doc = { key: 'main', rates: { USD: 2.95, RUB: null } };
    Object.entries($set || {}).forEach(([k, v]) => {
      if (k.startsWith('rates.')) {doc.rates[k.slice(6)] = v;} else {doc[k] = v;}
    });
    return lean(doc);
  });
});

describe('карты для переводов (E7)', () => {
  test('на странице только включённые и с реквизитами; карта в валюте заказа первой', () => {
    const st = { transferCards: [CARD, { ...CARD, name: 'Выкл', active: false }, { name: 'Пусто', cur: 'USD', details: ' ', active: true },
      { name: 'BoG', cur: 'USD', details: 'IBAN', active: true }] };
    expect(s.activeCards(st).map((c) => c.name)).toEqual([CARD.name, 'BoG']);
    expect(s.cardsForCurrency(st, 'USD')).toEqual([{ name: 'BoG', cur: 'USD', details: 'IBAN' }]);
    // Карты в валюте заказа нет — все включённые.
    expect(s.cardsForCurrency(st, 'EUR').map((c) => c.name)).toEqual([CARD.name, 'BoG']);
    expect(s.cardsForCurrency({}, 'BYN')).toEqual([]);
  });

  test('сохранение: названия карт — в список карт зачисления, засев больше не повторяется', async () => {
    const { after } = await s.updateCrmSettings({ transferCards: [{ ...CARD, name: '  ' + CARD.name + ' ' }] }, NOW);
    const [, { $set }] = CrmSettings.findOneAndUpdate.mock.calls[0];
    expect($set.accounts).toEqual([CARD.name]);
    expect($set.transferCardsSeeded).toBe(true);
    expect(after.transferCards).toEqual([{ id: null, ...CARD }]);
  });

  test('включить карту без реквизитов, два одинаковых названия, чужая валюта — 400', async () => {
    await expect(s.updateCrmSettings({ transferCards: [{ ...CARD, details: '' }] })).rejects.toMatchObject({ statusCode: 400 });
    await expect(s.updateCrmSettings({ transferCards: [CARD, { ...CARD, name: CARD.name.toUpperCase() }] }))
      .rejects.toThrow('одинаковым названием');
    await expect(s.updateCrmSettings({ transferCards: [{ ...CARD, cur: 'KZT' }] })).rejects.toThrow('валюта');
    await expect(s.updateCrmSettings({ transferCards: [{ ...CARD, name: '' }] })).rejects.toThrow('название');
    await expect(s.updateCrmSettings({ transferCards: 'x' })).rejects.toThrow('список карт');
    // Выключенную карту без реквизитов сохранить можно.
    await expect(s.updateCrmSettings({ transferCards: [{ ...CARD, details: '', active: false }] })).resolves.toBeTruthy();
    expect(CrmSettings.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  test('начальные карты засеваются один раз и выключенными, без полных номеров', async () => {
    await s.ensureCrmSettings();
    const seedCall = CrmSettings.updateOne.mock.calls.find(([f]) => f.transferCardsSeeded);
    expect(seedCall[0]).toEqual({ key: 'main', transferCardsSeeded: { $ne: true } });
    const cards = seedCall[1].$push.transferCards.$each;
    expect(cards.every((c) => c.active === false)).toBe(true);
    expect(JSON.stringify(cards)).not.toMatch(/\d{4} \d{4} \d{4}/);
  });
});

describe('курсы валют (E8)', () => {
  test('запятая как разделитель, пусто — не задан; дата обновляется только при изменении', async () => {
    const { after } = await s.updateCrmSettings({ rates: { USD: '2,95', EUR: '3.4512345678', GEL: '' } }, NOW);
    const [, { $set }] = CrmSettings.findOneAndUpdate.mock.calls[0];
    expect($set).toMatchObject({ 'rates.USD': 2.95, 'rates.EUR': 3.451235, 'rates.GEL': null });
    // EUR изменился — дата обновления курсов ставится.
    expect($set.ratesUpdatedAt).toEqual(NOW);
    expect(after.rates).toEqual({ USD: 2.95, RUB: null, EUR: 3.451235, GEL: null });

    CrmSettings.findOneAndUpdate.mockClear();
    await s.updateCrmSettings({ rates: { USD: 2.95 } }, NOW);
    expect(CrmSettings.findOneAndUpdate.mock.calls[0][1].$set.ratesUpdatedAt).toBeUndefined();
  });

  test('ноль, отрицательный, не число — 400, ничего не сохраняется', async () => {
    for (const v of ['0', '-1', 'abc', '100000']) {
      // eslint-disable-next-line no-await-in-loop
      await expect(s.updateCrmSettings({ rates: { USD: v } })).rejects.toThrow('Курс USD');
    }
    await expect(s.updateCrmSettings({ rates: 5 })).rejects.toThrow('Неверные курсы');
    expect(CrmSettings.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('на экране незаданный или кривой курс — null', () => {
    expect(s.settingsView({ rates: { USD: 3, RUB: 0, EUR: -1 } }).rates).toEqual({ USD: 3, RUB: null, EUR: null, GEL: null });
    expect(s.settingsView(null)).toMatchObject({ requireTransferConfirm: false, transferCards: [], ratesUpdatedAt: null });
  });

  test('пустое сохранение ничего не пишет', async () => {
    const r = await s.updateCrmSettings({});
    expect(CrmSettings.findOneAndUpdate).not.toHaveBeenCalled();
    expect(r.before).toEqual(r.after);
  });

  test('пересчёт в BYN: без курса — null в карточке и 0 в таблицах (почему «получено» 0 до ввода курсов)', () => {
    expect(toByn(100, 'BYN', {})).toBe(100);
    expect(toByn(100, null, {})).toBe(100);
    expect(toByn(10, 'USD', { USD: 2.95 })).toBeCloseTo(29.5);
    expect(toByn(10, 'USD', {})).toBeNull();
    const expr = toBynExpr('$amount', '$cur', { USD: 2.95, RUB: 0 });
    const branches = expr.$multiply[1].$switch.branches;
    expect(branches.map((b) => b.then)).toEqual([1, 2.95]);
    expect(expr.$multiply[1].$switch.default).toBe(0);
  });
});
