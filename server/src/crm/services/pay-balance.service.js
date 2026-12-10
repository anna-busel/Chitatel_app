const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../../config');
const logger = require('../../config/logger');
const { AppError } = require('../../middleware/error');
const CrmPayCode = require('../models/CrmPayCode');
const CrmClient = require('../models/CrmClient');
const { crmJwt } = require('./token.service');
const { round2 } = require('./view.helpers');

/**
 * Баланс на странице оплаты — только после кода из письма (CRM-PLAN E5, L7).
 *
 *   requestCode(email) — новый одноразовый код на почту (6 цифр, 15 мин,
 *     5 попыток, повтор не чаще раза в минуту). Ответ одинаковый, есть
 *     клиентка с такой почтой или нет: по странице нельзя узнать, кто в базе.
 *     Письмо уходит, только если клиентка есть и почта CRM подключена (F1);
 *     код генерируется и проверяется в любом случае. При NODE_ENV=test код
 *     возвращается в ответе (devCode), в остальных средах — нигде.
 *   verifyCode(email, code) — проверка → токен баланса (JWT scope
 *     'crm-pay-balance', 30 мин) + остаток. Токен приложения и CRM он не
 *     заменяет: middleware приложения отбивает любые scope 'crm*', CRM
 *     принимает только scope 'crm'.
 *   emailFromToken(token) — почта, подтверждённая кодом, или null.
 */

const CODE_TTL_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const RESEND_INTERVAL_MS = 60 * 1000;
const TOKEN_TTL = '30m';
const SCOPE = 'crm-pay-balance';

const bad = (message, status = 400, code = 'VALIDATION_ERROR') => new AppError(code, message, status);
const normEmail = (v) => String(v || '').trim().toLowerCase();

const hashCode = (email, code) => crypto
  .createHmac('sha256', config.jwt.secret)
  .update(`${SCOPE}:${normEmail(email)}:${String(code).trim()}`)
  .digest('hex');

function sameHash(a, b) {
  const ba = Buffer.from(String(a || ''), 'hex');
  const bb = Buffer.from(String(b || ''), 'hex');
  return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

const generateCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

/** «olga@mail.ru» → «o***@mail.ru»: подсказка, куда ушёл код. */
function maskEmail(email) {
  const [name, domain] = String(email || '').split('@');
  if (!domain) {return '';}
  return `${name.slice(0, 1)}***@${domain}`;
}

/** Действующая карточка клиентки по почте (не объединённая). */
function clientByEmail(email) {
  return CrmClient.findOne({ mergedInto: null, $or: [{ 'emails.email': email }, { primaryEmail: email }] });
}

/** → { sent: true, to, ttlMin[, devCode] } */
async function requestCode(rawEmail, now = new Date()) {
  const email = normEmail(rawEmail);
  const prev = await CrmPayCode.findOne({ email }).lean();
  if (prev && prev.sentAt && now.getTime() - new Date(prev.sentAt).getTime() < RESEND_INTERVAL_MS) {
    throw bad('Код уже отправлен. Повторно можно через минуту', 429, 'TOO_SOON');
  }
  const code = generateCode();
  await CrmPayCode.findOneAndUpdate(
    { email },
    { $set: { codeHash: hashCode(email, code), expiresAt: new Date(now.getTime() + CODE_TTL_MS), attempts: 0, sentAt: now } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  const client = await clientByEmail(email).select('_id').lean();
  if (client) {
    // eslint-disable-next-line global-require
    const mail = require('./crm-mail.service');
    try {
      const r = await mail.sendBalanceCode({ to: email, code, clientId: client._id, ttlMin: CODE_TTL_MS / 60000 });
      if (r.status !== 'sent') {logger.warn('CRM: код баланса не отправлен', { status: r.status });}
    } catch (err) {
      logger.warn('CRM: код баланса не отправлен', { message: err.message });
    }
  }
  const out = { sent: true, to: maskEmail(email), ttlMin: CODE_TTL_MS / 60000 };
  if (process.env.NODE_ENV === 'test') {out.devCode = code;}
  return out;
}

/** → { balanceToken, balance } */
async function verifyCode(rawEmail, rawCode, now = new Date()) {
  const email = normEmail(rawEmail);
  const code = String(rawCode || '').trim();
  const pc = await CrmPayCode.findOne({ email }).lean();
  if (!pc || !pc.codeHash) {throw bad('Неверный код', 400, 'CODE_INVALID');}
  if ((pc.attempts || 0) >= MAX_ATTEMPTS) {
    throw bad('Слишком много попыток. Запросите новый код', 400, 'TOO_MANY_ATTEMPTS');
  }
  if (!pc.expiresAt || new Date(pc.expiresAt).getTime() < now.getTime()) {
    throw bad('Срок действия кода истёк. Запросите новый код', 400, 'CODE_EXPIRED');
  }
  if (!/^\d{6}$/.test(code) || !sameHash(pc.codeHash, hashCode(email, code))) {
    await CrmPayCode.updateOne({ email, codeHash: pc.codeHash }, { $inc: { attempts: 1 } });
    if (MAX_ATTEMPTS - (pc.attempts || 0) - 1 <= 0) {
      throw bad('Слишком много попыток. Запросите новый код', 400, 'TOO_MANY_ATTEMPTS');
    }
    throw bad('Неверный код', 400, 'CODE_INVALID');
  }
  // Код одноразовый.
  await CrmPayCode.deleteOne({ email, codeHash: pc.codeHash });
  const client = await clientByEmail(email).select('balance').lean();
  const balanceToken = jwt.sign({ scope: SCOPE, email }, crmJwt.secret, { expiresIn: TOKEN_TTL });
  return { balanceToken, balance: round2(client ? client.balance : 0) };
}

/** Почта из токена баланса или null (нет, истёк, чужая подпись или scope). */
function emailFromToken(token) {
  if (!token) {return null;}
  try {
    const d = jwt.verify(String(token), crmJwt.secret);
    return d && d.scope === SCOPE && d.email ? normEmail(d.email) : null;
  } catch (_e) {
    return null;
  }
}

module.exports = {
  CODE_TTL_MS,
  MAX_ATTEMPTS,
  SCOPE,
  maskEmail,
  requestCode,
  verifyCode,
  emailFromToken,
  _hashCode: hashCode,
};
