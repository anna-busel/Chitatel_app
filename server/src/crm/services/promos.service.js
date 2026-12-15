const CrmPromo = require('../models/CrmPromo');
const CrmOrder = require('../models/CrmOrder');
const { AppError } = require('../../middleware/error');
const { untilEndOfMskDay } = require('../../utils/msk');

/**
 * Промокоды и акции (CRM-PLAN E2, 01.12.2026): список, создание, правка
 * (вкл/выкл, лимит, срок), удаление неиспользованного.
 * Проверка кода в заказе и на странице оплаты — order-actions.service.checkPromo.
 */

const bad = (message, status = 400) => new AppError('VALIDATION_ERROR', message, status);
const CODE_RX = /^[A-Z0-9][A-Z0-9_-]{2,29}$/;
const SCOPE_LABEL = { all: 'Все продукты', club: 'Клуб', content: 'Разборы и пакеты' };

// «Действует до» — до конца дня по Москве (15.12.2026; было по UTC).
const endOfDay = (v) => {
  const s = typeof v === 'string' ? v.slice(0, 10) : v;
  const d = untilEndOfMskDay(s);
  if (!d) {throw bad('Срок: неверная дата');}
  return d;
};

/** Состояние для подписи: on | off | expired | exhausted. */
function promoState(p, now = new Date()) {
  if (!p.active) {return 'off';}
  if (p.until && new Date(p.until) < now) {return 'expired';}
  if (p.limit && p.used >= p.limit) {return 'exhausted';}
  return 'on';
}
const STATE_LABEL = { on: 'Действует', off: 'Выключен', expired: 'Срок истёк', exhausted: 'Лимит исчерпан' };

function promoRow(p, now) {
  const state = promoState(p, now);
  return {
    id: String(p._id),
    code: p.code,
    type: p.type,
    value: p.value,
    disc: p.type === '%' ? `−${p.value}%` : `−${p.value} BYN`,
    scope: p.scope || 'all',
    scopeLabel: SCOPE_LABEL[p.scope || 'all'],
    limit: p.limit,
    used: p.used || 0,
    usedText: p.limit ? `${p.used || 0} из ${p.limit}` : String(p.used || 0),
    until: p.until || null,
    active: Boolean(p.active),
    state,
    stateLabel: STATE_LABEL[state],
    createdAt: p.createdAt || null,
  };
}

async function listPromos() {
  const items = await CrmPromo.find({}).sort({ active: -1, createdAt: -1 }).lean();
  const now = new Date();
  return { items: items.map((p) => promoRow(p, now)) };
}

function normalize(input, { creating }) {
  const out = {};
  if (creating) {
    const code = String(input.code || '').trim().toUpperCase();
    if (!CODE_RX.test(code)) {throw bad('Код: 3–30 знаков, латиница, цифры, «-» и «_»');}
    out.code = code;
    out.type = input.type;
    const v = Number(input.value);
    if (!Number.isFinite(v) || v <= 0) {throw bad('Размер скидки должен быть больше нуля');}
    if (input.type === '%' && v > 100) {throw bad('Скидка в процентах — не больше 100');}
    out.value = Math.round(v * 100) / 100;
    out.scope = input.scope || 'all';
  }
  if (input.limit !== undefined) {
    if (input.limit === null || input.limit === '') {out.limit = null;}
    else {
      const n = Number(input.limit);
      if (!Number.isInteger(n) || n < 1) {throw bad('Лимит — целое число от 1, или пусто');}
      out.limit = n;
    }
  }
  if (input.until !== undefined) {out.until = input.until ? endOfDay(input.until) : null;}
  if (input.active !== undefined) {out.active = Boolean(input.active);}
  return out;
}

async function createPromo(input) {
  const data = { active: true, limit: null, until: null, ...normalize(input, { creating: true }) };
  if (await CrmPromo.findOne({ code: data.code }).select('_id').lean()) {
    throw bad(`Промокод ${data.code} уже есть`, 409);
  }
  try {
    const doc = await CrmPromo.create(data);
    return promoRow(doc.toObject ? doc.toObject() : doc);
  } catch (err) {
    if (err && err.code === 11000) {throw bad(`Промокод ${data.code} уже есть`, 409);}
    throw err;
  }
}

async function loadPromo(id) {
  const p = await CrmPromo.findById(id).lean();
  if (!p) {throw bad('Промокод не найден', 404);}
  return p;
}

async function updatePromo(id, input) {
  const before = await loadPromo(id);
  const patch = normalize(input, { creating: false });
  if (patch.limit && patch.limit < (before.used || 0)) {
    throw bad(`Лимит меньше, чем уже использовано (${before.used})`);
  }
  const after = await CrmPromo.findByIdAndUpdate(id, { $set: patch }, { new: true }).lean();
  return { before, row: promoRow(after) };
}

/** Удалить можно только неиспользованный код, иначе — выключить. */
async function deletePromo(id) {
  const p = await loadPromo(id);
  const inOrders = await CrmOrder.countDocuments({ promoCode: p.code });
  if ((p.used || 0) > 0 || inOrders > 0) {
    throw bad('Промокод уже использовали — его можно только выключить', 409);
  }
  await CrmPromo.deleteOne({ _id: p._id });
  return p;
}

module.exports = { promoState, promoRow, normalize, listPromos, createPromo, updatePromo, deletePromo, SCOPE_LABEL };
