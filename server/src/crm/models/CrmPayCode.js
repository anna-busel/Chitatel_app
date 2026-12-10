const mongoose = require('mongoose');

/**
 * Одноразовый код из письма для страницы оплаты (CRM-PLAN E5, L7).
 *
 * Баланс клиентки на pay.chitatel.app показывается только после того, как
 * она введёт код, пришедший на её почту. Одна запись на почту: новый код
 * заменяет старый. Код хранится только как HMAC (codeHash), сам код — нигде.
 * Запись удаляется сама через сутки после истечения (TTL-индекс).
 */
const crmPayCodeSchema = new mongoose.Schema({
  email: { type: String, required: true, lowercase: true, trim: true },
  codeHash: { type: String, required: true },
  expiresAt: { type: Date, required: true },
  attempts: { type: Number, default: 0 },
  sentAt: { type: Date, default: Date.now },
});

crmPayCodeSchema.index({ email: 1 }, { unique: true });
crmPayCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 86400 });

module.exports = mongoose.model('CrmPayCode', crmPayCodeSchema);
