/**
 * Вписать сумму и валюту покупки магазина вручную (08.12.2026).
 *
 * До 08.12.2026 сервер сохранял сумму только для оплат в долларах. Покупки в
 * других валютах остались без суммы (в админке «сумма неизвестна», в CRM 0).
 * Реальную сумму берём из App Store Connect (Продажи и тренды / Платежи) и
 * вписываем этим скриптом. Новые покупки и продления сохраняют сумму сами.
 *
 * Запуск (из папки server):
 *   node src/scripts/set-store-price.js --list
 *       показать покупки в магазинах без суммы
 *   node src/scripts/set-store-price.js <id покупки> <сумма> <валюта>
 *       например: node src/scripts/set-store-price.js 6b1f... 3490 RUB
 *
 * Если валюта USD, заполняется и priceUsd (входит в выручку в долларах).
 * Заказы CRM этой покупки без суммы (0) получают ту же сумму, если CRM знает валюту.
 */
const mongoose = require('mongoose');
const config = require('../config');
const Purchase = require('../models/Purchase');
const User = require('../models/User');
const CrmOrder = require('../crm/models/CrmOrder');

// Валюты заказа CRM — как enum CURRENCIES в crm/models/CrmOrder.js.
const ORDER_CURRENCIES = ['BYN', 'USD', 'RUB', 'GEL', 'EUR'];

(async () => {
  await mongoose.connect(config.mongoUri);
  const args = process.argv.slice(2);

  if (args[0] === '--list' || !args.length) {
    const rows = await Purchase.find({
      platform: { $in: ['apple', 'google'] },
      environment: { $ne: 'sandbox' },
      priceUsd: null,
      priceAmount: null,
    })
      .sort({ purchasedAt: -1 })
      .lean();
    const users = await User.find({ _id: { $in: rows.map((r) => r.userId) } })
      .select('name email')
      .lean();
    const byId = new Map(users.map((u) => [String(u._id), u]));
    console.log('Покупок в магазинах без суммы: ' + rows.length);
    rows.forEach((p) => {
      const u = byId.get(String(p.userId)) || {};
      console.log(
        '  ' + p._id + '  ' + (p.purchasedAt ? p.purchasedAt.toISOString().slice(0, 10) : '-') + '  ' +
          p.platform + '  ' + (p.appleProductId || p.itemId || '') + '  ' + (u.email || u.name || '-')
      );
    });
    await mongoose.disconnect();
    return;
  }

  const [id, amountRaw, curRaw] = args;
  const amount = Number(String(amountRaw || '').replace(',', '.'));
  const currency = String(curRaw || '').trim().toUpperCase();
  if (!mongoose.Types.ObjectId.isValid(id) || !Number.isFinite(amount) || amount < 0 || !/^[A-Z]{3}$/.test(currency)) {
    console.error('Формат: node src/scripts/set-store-price.js <id покупки> <сумма> <валюта, 3 буквы>');
    process.exit(1);
  }

  const set = { priceAmount: amount, priceCurrency: currency };
  if (currency === 'USD') {set.priceUsd = amount;}
  const p = await Purchase.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();
  if (!p) {
    console.error('Покупка не найдена: ' + id);
    process.exit(1);
  }
  console.log('Покупка ' + id + ': ' + amount + ' ' + currency);

  if (ORDER_CURRENCIES.includes(currency)) {
    // Только заказы без суммы: у продлений одной подписки один purchaseId, а
    // заказ с уже известной суммой не трогаем.
    const orders = (await CrmOrder.find({ purchaseId: p._id })).filter((o) => !o.price);
    for (const o of orders) {
      o.price = amount;
      o.cur = currency;
      (o.payments || []).forEach((pay) => {
        pay.amount = amount;
        pay.cur = currency;
      });
      o.history.push({ at: new Date(), who: 'Система', text: 'Сумма оплаты вписана по отчёту магазина: ' + amount + ' ' + currency });
      await o.save();
      console.log('  заказ CRM №' + o.num + ' обновлён');
    }
  } else {
    console.log('  CRM не знает валюту ' + currency + ' — заказ CRM не меняли');
  }
  await mongoose.disconnect();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
