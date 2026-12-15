/**
 * CRM E2: промокоды — создание, правка, удаление, подписи состояния.
 */
const CrmPromo = require('../src/crm/models/CrmPromo');
const CrmOrder = require('../src/crm/models/CrmOrder');
const svc = require('../src/crm/services/promos.service');

const lean = (v) => ({ lean: () => Promise.resolve(v), select: () => ({ lean: () => Promise.resolve(v) }) });

afterEach(() => jest.restoreAllMocks());

describe('промокоды', () => {
  test('состояние: выключен, срок истёк, лимит исчерпан, действует', () => {
    const now = new Date('2026-12-01T12:00:00Z');
    expect(svc.promoState({ active: false }, now)).toBe('off');
    expect(svc.promoState({ active: true, until: new Date('2026-11-30') }, now)).toBe('expired');
    expect(svc.promoState({ active: true, limit: 5, used: 5 }, now)).toBe('exhausted');
    expect(svc.promoState({ active: true, limit: 5, used: 2 }, now)).toBe('on');
  });

  test('код в верхнем регистре, процент не больше 100, срок до конца дня', async () => {
    jest.spyOn(CrmPromo, 'findOne').mockReturnValue(lean(null));
    const create = jest.spyOn(CrmPromo, 'create').mockImplementation(async (d) => ({ _id: 'p1', used: 0, ...d }));
    const row = await svc.createPromo({ code: 'winter15', type: '%', value: 15, scope: 'club', until: '2026-12-31' });
    expect(create.mock.calls[0][0]).toMatchObject({ code: 'WINTER15', active: true, scope: 'club' });
    // До конца дня по Москве (15.12.2026).
    expect(create.mock.calls[0][0].until.toISOString()).toBe('2026-12-31T20:59:59.999Z');
    expect(row.disc).toBe('−15%');
    await expect(svc.createPromo({ code: 'BIG', type: '%', value: 150 })).rejects.toThrow('не больше 100');
    await expect(svc.createPromo({ code: 'а', type: 'fixed', value: 10 })).rejects.toThrow('латиница');
  });

  test('повтор кода — 409', async () => {
    jest.spyOn(CrmPromo, 'findOne').mockReturnValue(lean({ _id: 'x' }));
    await expect(svc.createPromo({ code: 'WINTER15', type: '%', value: 10 })).rejects.toMatchObject({ statusCode: 409 });
  });

  test('лимит меньше использованного — отказ', async () => {
    jest.spyOn(CrmPromo, 'findById').mockReturnValue(lean({ _id: 'p1', code: 'X', used: 4 }));
    await expect(svc.updatePromo('p1', { limit: 3 })).rejects.toThrow('уже использовано');
  });

  test('удалить использованный нельзя', async () => {
    jest.spyOn(CrmPromo, 'findById').mockReturnValue(lean({ _id: 'p1', code: 'X', used: 0 }));
    jest.spyOn(CrmOrder, 'countDocuments').mockResolvedValue(1);
    const del = jest.spyOn(CrmPromo, 'deleteOne');
    await expect(svc.deletePromo('p1')).rejects.toThrow('только выключить');
    expect(del).not.toHaveBeenCalled();
  });
});
