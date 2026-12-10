const CrmSettings = require('../models/CrmSettings');
const { AppError } = require('../../middleware/error');

/**
 * Настройки CRM (CRM-PLAN A7, E7, E8).
 *
 * ensureCrmSettings() вызывается при старте сервера (server.js). Идемпотентна:
 * $setOnInsert срабатывает только при создании документа, уже заданные
 * значения не перезаписываются. Начальные карты для переводов (E7) дописываются
 * один раз (флаг transferCardsSeeded): если команда потом удалит карту, она
 * не вернётся после перезапуска.
 *
 * Значения по умолчанию:
 * - «Анна подтверждает переводы» — выкл;
 * - курсы валют к BYN — не заданы (null), вводятся в «Настройки → Курсы валют».
 *
 * Карты для переводов — данные команды (crm-decisions, 07.12): МТБанк BYN
 * (карта …2310) и Bank of Georgia USD (счёт …7347, IBAN, SWIFT). Полных
 * номеров карт и имени получателя у разработчика нет, поэтому обе карты
 * засеяны ВЫКЛЮЧЕННЫМИ: администратор дописывает реквизиты в настройках CRM и
 * включает «Показывать на странице оплаты».
 */
const CURRENCIES = ['BYN', 'USD', 'RUB', 'GEL', 'EUR'];
const RATE_CURS = ['USD', 'RUB', 'EUR', 'GEL'];

const DEFAULTS = Object.freeze({
  requireTransferConfirm: false,
  accounts: [],
  rates: { USD: null, RUB: null, EUR: null, GEL: null },
  storeFeePct: 15,
  senderEmail: null,
  balanceReminder: { monthlyDay: null, daysBeforeClub: null },
});

const SEED_CARDS = Object.freeze([
  Object.freeze({
    name: 'МТБанк ··2310 · BYN',
    cur: 'BYN',
    details: 'МТБанк, карта в BYN\nНомер карты: ···· 2310 (впишите полный номер)\nПолучатель: (впишите)',
    active: false,
  }),
  Object.freeze({
    name: 'Bank of Georgia ··7347 · USD',
    cur: 'USD',
    details: 'Bank of Georgia, счёт в USD (···· 7347)\nIBAN: GE94BG0000000499009798USD\nSWIFT: BAGAGE22\nПолучатель: (впишите)',
    active: false,
  }),
]);

async function seedTransferCards() {
  await CrmSettings.updateOne(
    { key: 'main', transferCardsSeeded: { $ne: true } },
    {
      $set: { transferCardsSeeded: true },
      $push: { transferCards: { $each: SEED_CARDS.map((c) => ({ ...c })) } },
      $addToSet: { accounts: { $each: SEED_CARDS.map((c) => c.name) } },
    }
  );
}

const ensureCrmSettings = async () => {
  const doc = await CrmSettings.findOneAndUpdate(
    { key: 'main' },
    { $setOnInsert: { key: 'main', ...DEFAULTS } },
    { upsert: true, new: true, setDefaultsOnInsert: false }
  ).lean();
  if (doc && doc.transferCardsSeeded) {return doc;}
  await seedTransferCards();
  return CrmSettings.findOne({ key: 'main' }).lean();
};

const getCrmSettings = async () => {
  const doc = await CrmSettings.findOne({ key: 'main' }).lean();
  return doc || ensureCrmSettings();
};

/* ------------------------------------------------------------------ *
 *                       КАРТЫ ДЛЯ ПЕРЕВОДОВ (E7)                      *
 * ------------------------------------------------------------------ */

const cardsOf = (s) => ((s && s.transferCards) || []).filter((c) => c && c.name);

/** Карты, которые видит клиентка: включены и с реквизитами. */
const activeCards = (s) => cardsOf(s).filter((c) => c.active && String(c.details || '').trim());

/**
 * Карты для оплаты заказа в валюте cur: сначала карты той же валюты;
 * если таких нет — все включённые.
 */
function cardsForCurrency(s, cur) {
  const all = activeCards(s);
  const same = all.filter((c) => c.cur === (cur || 'BYN'));
  return (same.length ? same : all).map((c) => ({ name: c.name, cur: c.cur, details: String(c.details).trim() }));
}

/* ------------------------------------------------------------------ *
 *                        ЭКРАН НАСТРОЕК (E7, E8)                      *
 * ------------------------------------------------------------------ */

const bad = (message) => new AppError('VALIDATION_ERROR', message, 400);

function settingsView(s) {
  const r = (s && s.rates) || {};
  return {
    requireTransferConfirm: Boolean(s && s.requireTransferConfirm),
    transferCards: cardsOf(s).map((c) => ({
      id: c._id ? String(c._id) : null,
      name: c.name,
      cur: c.cur || 'BYN',
      details: c.details || '',
      active: Boolean(c.active),
    })),
    rates: RATE_CURS.reduce((acc, k) => ({ ...acc, [k]: Number(r[k]) > 0 ? Number(r[k]) : null }), {}),
    ratesUpdatedAt: (s && s.ratesUpdatedAt) || null,
  };
}

/** Проверить и привести список карт из формы. */
function normCards(list) {
  if (!Array.isArray(list)) {throw bad('Неверный список карт');}
  if (list.length > 20) {throw bad('Не больше 20 карт');}
  const seen = new Set();
  return list.map((c) => {
    const name = String((c && c.name) || '').trim();
    if (!name) {throw bad('У карты должно быть название');}
    if (name.length > 120) {throw bad('Название карты — не длиннее 120 символов');}
    const key = name.toLowerCase();
    if (seen.has(key)) {throw bad(`Две карты с одинаковым названием: ${name}`);}
    seen.add(key);
    const cur = c.cur || 'BYN';
    if (!CURRENCIES.includes(cur)) {throw bad('Неверная валюта карты');}
    const details = String(c.details || '').trim();
    if (details.length > 2000) {throw bad('Реквизиты — не длиннее 2000 символов');}
    const active = Boolean(c.active);
    if (active && !details) {throw bad(`Чтобы показывать карту «${name}» на странице оплаты, впишите реквизиты`);}
    return { name, cur, details, active };
  });
}

/** Проверить курсы: число > 0 или null (не задан). */
function normRates(rates) {
  if (!rates || typeof rates !== 'object') {throw bad('Неверные курсы');}
  const out = {};
  RATE_CURS.forEach((k) => {
    if (!(k in rates)) {return;}
    const v = rates[k];
    if (v === null || v === '' || v === undefined) {
      out[k] = null;
      return;
    }
    const n = Number(String(v).replace(',', '.'));
    if (!(Number.isFinite(n) && n > 0 && n < 100000)) {throw bad(`Курс ${k} — положительное число`);}
    out[k] = Math.round(n * 1e6) / 1e6;
  });
  return out;
}

/**
 * Сохранить настройки с экрана: { requireTransferConfirm?, transferCards?, rates? }.
 * Названия карт записываются и в accounts — по ним менеджер выбирает карту
 * зачисления. → { before, after } (вид для экрана)
 */
async function updateCrmSettings(body, now = new Date()) {
  const before = await getCrmSettings();
  const $set = {};
  if (body.requireTransferConfirm !== undefined) {$set.requireTransferConfirm = Boolean(body.requireTransferConfirm);}
  if (body.transferCards !== undefined) {
    const cards = normCards(body.transferCards);
    $set.transferCards = cards;
    $set.accounts = cards.map((c) => c.name);
    $set.transferCardsSeeded = true;
  }
  if (body.rates !== undefined) {
    const rates = normRates(body.rates);
    const prev = (before && before.rates) || {};
    let changed = false;
    Object.entries(rates).forEach(([k, v]) => {
      $set[`rates.${k}`] = v;
      if ((prev[k] === undefined ? null : prev[k]) !== v) {changed = true;}
    });
    if (changed) {$set.ratesUpdatedAt = now;}
  }
  if (!Object.keys($set).length) {return { before: settingsView(before), after: settingsView(before) };}
  const after = await CrmSettings.findOneAndUpdate({ key: 'main' }, { $set }, { new: true, upsert: true }).lean();
  return { before: settingsView(before), after: settingsView(after) };
}

module.exports = {
  CURRENCIES,
  RATE_CURS,
  DEFAULTS,
  SEED_CARDS,
  ensureCrmSettings,
  getCrmSettings,
  activeCards,
  cardsForCurrency,
  settingsView,
  updateCrmSettings,
};
