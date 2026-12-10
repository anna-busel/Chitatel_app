const mongoose = require('mongoose');

/**
 * Активность участницы за день — для серии (UPDATES-PLAN I1, 10.12.2026).
 *
 * date — 'YYYY-MM-DD' по часовому поясу участницы (User.timezone, по
 * умолчанию Europe/Moscow) на момент записи.
 * - listenedSeconds — реальное время прослушивания за день (I2, клиент шлёт
 *   listenedSecondsSinceLast в POST /api/progress); ≥600 с → день засчитан;
 * - readPages — «Сегодня читала» (I3, POST /api/streak/read);
 * - posted — фото в ленте (H7, с лентой R5; сейчас не пишется);
 * - counted — день засчитан в серию (ставит только streak.service.markDay);
 * - freezeUsed — пропуск закрыт заморозкой (ночной пересчёт, I4).
 *
 * Стирается вместе с аккаунтом (A4, routes/auth.js).
 */
const dailyActivitySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    listenedSeconds: { type: Number, default: 0 },
    readPages: { type: Number, default: 0 },
    posted: { type: Boolean, default: false },
    counted: { type: Boolean, default: false },
    countedReason: { type: String, default: null },
    freezeUsed: { type: Boolean, default: false },
  },
  { timestamps: true }
);

dailyActivitySchema.index({ userId: 1, date: 1 }, { unique: true });

module.exports = mongoose.model('DailyActivity', dailyActivitySchema);
