/**
 * Оплата от провайдера (E4 bePaid, E6 lava.top), 30.12.2026: платёж приходит
 * уведомлением, а не от менеджера. Повтор того же уведомления (extId) ничего
 * не добавляет. Заказ уже оплачен или закрыт, валюта не та — платёж не
 * пишется, в историю идёт пометка для менеджера, деньги разбираются руками.
 * Сумма больше остатка (заказ изменили после выставления счёта) — пишется
 * как пришла: деньги уже списаны, лишнее менеджер вернёт.
 *
 * Доступ и письмо «Доступ открыт» — тем же access.applyOrder, что и у
 * платежа менеджера (order-actions.addPayment).
 */
const mongoose = require('mongoose');
const logger = require('../../config/logger');
const CrmEvent = require('../models/CrmEvent');
const access = require('./access.service');
const { computeStatus } = require('./order-actions.service');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fmtMoney = (n, cur) => `${String(round2(n)).replace('.', ',')} ${cur || 'BYN'}`;
const LABEL = { bepaid: 'bePaid', lava: 'lava.top' };

/** → { action: 'added' | 'duplicate' | 'skipped', order, reason? } */
async function recordProviderPayment(order, { amount, cur, method, extId, note = null }) {
  const who = LABEL[method] || method;
  if (extId && (order.payments || []).some((p) => p.extId === String(extId))) {
    return { action: 'duplicate', order };
  }
  if (!Array.isArray(order.history)) {order.history = [];}
  const sum = round2(amount);
  const orderCur = order.cur || 'BYN';
  let reason = null;
  if (!(sum > 0)) {reason = 'сумма 0';}
  else if (cur && cur !== orderCur) {reason = `валюта ${cur}, а заказ в ${orderCur}`;}
  else if (!['new', 'partial'].includes(order.status)) {reason = `заказ уже в статусе «${order.status}»`;}
  if (reason) {
    order.history.push({
      at: new Date(),
      who,
      text: `Пришла оплата ${fmtMoney(sum, cur || orderCur)} (${extId || 'без номера'}), не проведена: ${reason}. Проверьте вручную`,
    });
    await order.save();
    logger.warn('CRM: оплата провайдера не проведена', { orderId: String(order._id), method, extId, reason });
    return { action: 'skipped', order, reason };
  }
  const pay = {
    _id: new mongoose.Types.ObjectId(),
    amount: sum,
    cur: orderCur,
    method,
    at: new Date(),
    pending: false,
    account: null,
    note,
    extId: extId ? String(extId) : null,
    by: null,
  };
  order.payments.push(pay);
  order.history.push({ at: new Date(), who, text: `Платёж ${fmtMoney(sum, orderCur)} · ${who}${extId ? ` (${extId})` : ''}` });
  order.status = computeStatus(order);
  await order.save();
  const result = await access.applyOrder(order, { who });
  try {
    await CrmEvent.create({
      clientId: order.clientId,
      orderId: order._id,
      who,
      text: `Заказ №${order.num}: оплата ${fmtMoney(sum, orderCur)} через ${who}`,
      type: 'order',
    });
  } catch (err) {
    logger.warn('CRM event не записан', { message: err.message });
  }
  return { action: 'added', order, payment: pay, access: result };
}

module.exports = { recordProviderPayment };
