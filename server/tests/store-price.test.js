/**
 * Сумма и валюта оплаты из транзакции магазина (08.12.2026):
 * purchase.service.storePrice. Раньше сумма сохранялась только для оплат в
 * долларах, покупки в рублях, евро и т.п. показывались в админке и CRM как 0.
 */
const { storePrice } = require('../src/services/purchase.service');

describe('storePrice', () => {
  test('рубли: price в миллиединицах → сумма и валюта', () => {
    expect(storePrice({ price: 3490000, currency: 'RUB' })).toEqual({ amount: 3490, currency: 'RUB' });
  });

  test('доллары тоже сохраняются', () => {
    expect(storePrice({ price: 27990, currency: 'USD' })).toEqual({ amount: 27.99, currency: 'USD' });
  });

  test('валюта в нижнем регистре приводится к верхнему', () => {
    expect(storePrice({ price: 89900, currency: 'gel' })).toEqual({ amount: 89.9, currency: 'GEL' });
  });

  test('нет цены или валюты → null (прежнее значение не затираем)', () => {
    expect(storePrice({ currency: 'RUB' })).toBeNull();
    expect(storePrice({ price: 1000 })).toBeNull();
    expect(storePrice(null)).toBeNull();
    expect(storePrice({ price: 'abc', currency: 'RUB' })).toBeNull();
  });
});
