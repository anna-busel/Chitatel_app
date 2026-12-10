const mongoose = require('mongoose');

/**
 * Настройки CRM — один документ (CRM-PLAN §2, задача A7).
 *
 * key всегда 'main' (уникальный) — так документ один и upsert идемпотентен.
 * Начальные значения ставит crm/services/settings.service.ensureCrmSettings()
 * при старте сервера. Экран «Настройки» (E7/E8): переводы на карту и курсы;
 * остальные значения пока правятся разработчиком (блок M).
 *
 * rates — курс к BYN (сколько BYN за 1 единицу валюты); null = не задан.
 * Вводятся вручную на экране «Настройки → Курсы валют» (E8), выручка в CRM
 * пересчитывается в BYN по текущим курсам.
 *
 * transferCards — карты/счета для переводов (E7): название, валюта, реквизиты
 * текстом (их видит клиентка на странице оплаты и в письме), active — показывать
 * ли на странице оплаты. accounts — названия тех же карт (по ним менеджер
 * отмечает, куда пришёл перевод); при сохранении настроек синхронизируются.
 */
const transferCardSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  cur: { type: String, enum: ['BYN', 'USD', 'RUB', 'GEL', 'EUR'], default: 'BYN' },
  details: { type: String, default: '' },
  active: { type: Boolean, default: false },
});

const crmSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'main' },
    // «Анна подтверждает переводы».
    requireTransferConfirm: { type: Boolean, default: false },
    // Карты/счета для переводов: 'Карта Анны · BYN'.
    accounts: { type: [String], default: [] },
    transferCards: { type: [transferCardSchema], default: [] },
    // Начальные карты (данные команды 07.12) засеяны один раз — удалённые не вернутся.
    transferCardsSeeded: { type: Boolean, default: false },
    rates: {
      USD: { type: Number, default: null },
      RUB: { type: Number, default: null },
      EUR: { type: Number, default: null },
      GEL: { type: Number, default: null },
    },
    ratesUpdatedAt: { type: Date, default: null },
    storeFeePct: { type: Number, default: 15 },
    senderEmail: { type: String, default: null },
    balanceReminder: {
      monthlyDay: { type: Number, default: null },
      daysBeforeClub: { type: Number, default: null },
    },
  },
  { timestamps: true }
);

crmSettingsSchema.index({ key: 1 }, { unique: true });

module.exports = mongoose.model('CrmSettings', crmSettingsSchema);
