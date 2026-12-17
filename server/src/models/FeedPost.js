const mongoose = require('mongoose');

/**
 * Пост ленты на Главной (UPDATES-PLAN H1, 18.12.2026).
 *
 * Сейчас только фото (type 'photo'): фото книги с подписью и необязательной
 * книгой. События (type 'event', H4) — когда Анна решит, нужны ли они; поля
 * под них есть, роуты их не создают.
 *
 * Фото два размера (H3, решение 17.12): приложение само уменьшает снимок и
 * присылает полный (до 1600 px) и превью (до 480 px). Пути — от
 * AUDIO_BASE_PATH, как у полки и аватара: feed/<userId>/<file>
 * (image.service.feedDir). Превью нет (старый клиент) — везде полный.
 *
 * source: 'feed' — опубликовала с Главной; 'streak' — фото дня с экрана серии
 * (I7: с лентой фото дня публикуется в ленту, Анна/Гиорги 13.12). Любое фото
 * в ленте засчитывает день серии (H7).
 *
 * isHidden — скрыла Анна (по жалобе в админке или кнопкой в приложении).
 * Скрытый пост не виден никому, в том числе автору.
 * Автор может удалить свой пост; при удалении аккаунта стираются все посты,
 * файлы и лайки (A4, routes/auth.js → feed.service.deleteUserFeed).
 */
const feedPostSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    type: { type: String, enum: ['photo', 'event'], default: 'photo' },
    source: { type: String, enum: ['feed', 'streak'], default: 'feed' },
    photoStoragePath: { type: String, default: null },
    previewStoragePath: { type: String, default: null },
    // Размер полного фото (присылает приложение) — чтобы карточка сразу
    // заняла нужную высоту и лента не прыгала при подгрузке.
    width: { type: Number, default: null },
    height: { type: Number, default: null },
    caption: { type: String, default: '', maxlength: 500 },
    // Книга к фото: разбор из каталога или книга с полки участницы.
    bookId: { type: mongoose.Schema.Types.ObjectId, ref: 'Book', default: null },
    shelfItemId: { type: mongoose.Schema.Types.ObjectId, ref: 'ShelfItem', default: null },
    // H4 (события) — пока не используется.
    eventKind: { type: String, default: null },
    eventData: { type: mongoose.Schema.Types.Mixed, default: null },
    likeCount: { type: Number, default: 0, min: 0 },
    reportCount: { type: Number, default: 0 },
    isHidden: { type: Boolean, default: false },
    hiddenAt: { type: Date, default: null },
  },
  { timestamps: true }
);

feedPostSchema.index({ createdAt: -1, _id: -1 });
feedPostSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('FeedPost', feedPostSchema);
