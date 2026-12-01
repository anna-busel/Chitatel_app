/**
 * Способы оплаты на странице (CRM-PLAN E3 → E4 bePaid, E6 lava.top, E7 перевод).
 *
 * Здесь только реестр: какие способы подключены и как начать оплату.
 * Пока ключей нет (bePaid и lava — до 07.12, реквизиты карт — тогда же),
 * способов нет, и страница оплаты честно говорит, что оплата откроется позже.
 * E4/E6/E7 добавят сюда start() каждого провайдера.
 */
const { AppError } = require('../../middleware/error');

const METHODS = {
  bepaid: {
    label: 'Банковская карта',
    via: 'Карты Беларуси и России · bePaid',
    configured: () => Boolean(process.env.BEPAID_SHOP_ID && process.env.BEPAID_SECRET_KEY),
    start: null,
  },
  lava: {
    label: 'Карта, оплата в рублях',
    via: 'lava.top',
    configured: () => Boolean(process.env.LAVA_API_KEY),
    start: null,
  },
  transfer: {
    label: 'Перевод на карту',
    via: 'Иностранные карты · реквизиты придут письмом',
    configured: () => false,
    start: null,
  },
};

/** Способы, которыми можно платить прямо сейчас: [{ id, label, via }]. */
function availableMethods() {
  return Object.entries(METHODS)
    .filter(([, m]) => m.configured() && typeof m.start === 'function')
    .map(([id, m]) => ({ id, label: m.label, via: m.via }));
}

/** Начать оплату заказа: { type: 'redirect', url } | { type: 'transfer', text }. */
async function startPayment(order, method, ctx) {
  const m = METHODS[method];
  if (!m || !m.configured() || typeof m.start !== 'function') {
    throw new AppError('METHOD_UNAVAILABLE', 'Этот способ оплаты пока не подключён', 400);
  }
  return m.start(order, ctx);
}

module.exports = { METHODS, availableMethods, startPayment };
