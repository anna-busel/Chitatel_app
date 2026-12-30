/**
 * Способы оплаты на странице (CRM-PLAN E3 → E4 bePaid, E6 lava.top, E7 перевод).
 *
 * Здесь только реестр: какие способы подключены и как начать оплату.
 * bePaid (E4) подключён 30.12 (bepaid.service.js), lava (E6) — 30.12 (lava.service.js).
 * У способа curs — валюты, в которых он берёт оплату: bePaid — BYN/USD/EUR,
 * lava — RUB/USD/EUR; у перевода curs нет — любая валюта (реквизиты подбирает
 * cardsForCurrency). Перевод на карту (E7) доступен, когда
 * в «Настройки → Переводы на карту» есть хотя бы одна включённая карта с
 * реквизитами.
 *
 * configured(getSettings) может быть async; getSettings() — настройки CRM,
 * читаются из базы только если способу они нужны.
 *
 * E5: start(order, ctx) берёт сумму ctx.left (= leftOf(order)), а не итог
 * заказа: часть могла быть уже оплачена с баланса.
 */
const { AppError } = require('../../middleware/error');
const logger = require('../../config/logger');
const { getCrmSettings, activeCards, cardsForCurrency } = require('./settings.service');
const crmMail = require('./crm-mail.service');
const bepaid = require('./bepaid.service');
const lava = require('./lava.service');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const MANAGER_URL = 'https://t.me/manager_bookclub';

/** Сколько осталось оплатить по заказу (подтверждённые платежи вычитаются). */
function leftToPay(order) {
  const total = round2((Number(order.price) || 0) - (Number(order.discount) || 0));
  const paid = round2((order.payments || []).filter((p) => !p.pending).reduce((s, p) => s + (Number(p.amount) || 0), 0));
  return Math.max(0, round2(total - paid));
}

/**
 * E7: реквизиты карты под валюту заказа на странице + те же реквизиты письмом.
 * Заказ остаётся «Не оплачен»; платёж проводит менеджер в CRM по скрину,
 * выбирая карту, на которую пришли деньги (CrmOrder.payments[].account).
 */
async function startTransfer(order, ctx = {}) {
  const settings = ctx.settings || (await getCrmSettings());
  const cards = cardsForCurrency(settings, order.cur);
  if (!cards.length) {
    throw new AppError('METHOD_UNAVAILABLE', 'Этот способ оплаты пока не подключён', 400);
  }
  const amount = leftToPay(order);
  const cur = order.cur || 'BYN';
  const text = [
    `Переведите ${String(amount).replace('.', ',')} ${cur} по реквизитам ниже.`,
    'После перевода пришлите скрин менеджеру — она проведёт оплату, и доступ откроется.',
    'Реквизиты мы также отправили вам на почту.',
  ].join('\n');
  let mail = { status: 'skipped' };
  try {
    mail = await crmMail.sendTransferDetails(order, { cards, amount, cur });
  } catch (err) {
    logger.warn('CRM: письмо с реквизитами не отправлено', { message: err.message });
    mail = { status: 'failed' };
  }
  return { type: 'transfer', text, amount, cur, cards, managerUrl: MANAGER_URL, mail: mail.status };
}

const METHODS = {
  bepaid: {
    label: 'Банковская карта',
    via: 'Visa, Mastercard, Белкарт · оплата на странице bePaid',
    curs: () => bepaid.CURRENCIES,
    configured: () => bepaid.configured(),
    // E4 (30.12): счёт в bePaid на остаток заказа, клиентка уходит на их страницу.
    start: (order, ctx) => bepaid.createCheckout(order, ctx),
  },
  lava: {
    label: 'Российская или иностранная карта',
    via: 'Карты РФ, СБП, карты других стран, PayPal · оплата в рублях или долларах на странице lava.top',
    curs: () => lava.CURRENCIES,
    configured: () => lava.configured(),
    // E6 (30.12): счёт в lava на остаток заказа в его валюте (RUB/USD/EUR).
    start: (order, ctx) => lava.createInvoice(order, ctx),
  },
  transfer: {
    label: 'Перевод на карту',
    via: 'Иностранные карты · реквизиты покажем после заказа и пришлём письмом',
    configured: async (getSettings) => activeCards(await getSettings()).length > 0,
    start: startTransfer,
  },
};

function lazySettings() {
  let p = null;
  return () => {
    if (!p) {p = getCrmSettings();}
    return p;
  };
}

/**
 * Способы, которыми можно платить прямо сейчас: [{ id, label, via, curs }].
 * curs (валюта или список) — оставить только способы, которые берут хотя бы одну из них.
 */
async function availableMethods(curs = null) {
  const getSettings = lazySettings();
  const want = curs ? [].concat(curs) : null;
  const out = [];
  for (const [id, m] of Object.entries(METHODS)) {
    if (typeof m.start !== 'function') {continue;}
    // eslint-disable-next-line no-await-in-loop
    if (!(await m.configured(getSettings))) {continue;}
    // eslint-disable-next-line no-await-in-loop
    const mc = m.curs ? await m.curs(getSettings) : [];
    if (want && m.curs && !mc.some((c) => want.includes(c))) {continue;}
    out.push({ id, label: m.label, via: m.via, curs: m.curs ? mc : null });
  }
  return out;
}

/** Начать оплату заказа: { type: 'redirect', url } | { type: 'transfer', text, cards, … }. */
async function startPayment(order, method, ctx) {
  const m = METHODS[method];
  if (!m || typeof m.start !== 'function' || !(await m.configured(lazySettings()))) {
    throw new AppError('METHOD_UNAVAILABLE', 'Этот способ оплаты пока не подключён', 400);
  }
  return m.start(order, ctx);
}

module.exports = { METHODS, availableMethods, startPayment, startTransfer, leftToPay };
