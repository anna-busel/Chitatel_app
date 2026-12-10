const mongoose = require('mongoose');

/**
 * Книга на полке участницы (UPDATES-PLAN G1, 10.12.2026).
 *
 * Три полки: «Читаю» (reading), «Прочитала» (read), «Планирую» (planned).
 * Два вида записей:
 * - разбор из каталога — bookId, название/автор/обложка берутся из Book
 *   (coverImageUrl), свои поля пустые;
 * - своя книга — bookId = null, customTitle/customAuthor и необязательное фото
 *   (photoStoragePath — путь от AUDIO_BASE_PATH, как у аватара, см.
 *   image.service.shelfDir).
 *
 * source: 'auto' — положил сервер (G3: начала слушать → reading, дослушала →
 * read); 'manual' — добавила или переложила сама. Авто трогает только записи
 * с source 'auto'. Если участница убрала разбор с полки, запись остаётся с
 * removedAt — чтобы автодобавление не вернуло её при следующем прослушивании;
 * в выдаче таких нет. Своя книга удаляется целиком (вместе с фото).
 *
 * При удалении аккаунта стираются все записи и файлы фото (A4, routes/auth.js).
 */
const shelfItemSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['reading', 'read', 'planned'],
      required: true,
    },
    bookId: { type: mongoose.Schema.Types.ObjectId, ref: 'Book', default: null },
    customTitle: { type: String, default: '', maxlength: 200 },
    customAuthor: { type: String, default: '', maxlength: 200 },
    photoStoragePath: { type: String, default: null },
    source: { type: String, enum: ['auto', 'manual'], default: 'manual' },
    // Разбор убран с полки самой участницей — не показываем и не возвращаем авто.
    removedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// Один разбор — одна запись у участницы (свои книги без bookId не ограничены).
shelfItemSchema.index(
  { userId: 1, bookId: 1 },
  { unique: true, partialFilterExpression: { bookId: { $type: 'objectId' } } }
);

module.exports = mongoose.model('ShelfItem', shelfItemSchema);
