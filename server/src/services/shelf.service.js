const fs = require('fs');
const logger = require('../config/logger');
const ShelfItem = require('../models/ShelfItem');
const Book = require('../models/Book');
const imageService = require('./image.service');

/**
 * Полка (UPDATES-PLAN G, 10.12.2026): автодобавление разборов, выдача полки
 * (своей и в чужом профиле), удаление вместе с аккаунтом.
 */

/**
 * Ключ ТЕКУЩЕГО месяца в формате Book.clubMonth ('2026-09'). UTC —
 * согласовано с monthBounds в admin-club.js (VPS живёт в UTC).
 */
function currentClubMonthKey(now = new Date()) {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Считать ли разбор ДОСЛУШАННЫМ (01.09.2026; перенесено сюда из
 * routes/progress.js 10.12.2026, чтобы полка и скрипт backfill-shelf считали
 * «Прочитала» так же, как «Мой прогресс»).
 *
 * Общее правило: прослушаны все части. Клубный разбор ТЕКУЩЕГО месяца
 * дослушанным не считается никогда — части добавляются в течение месяца
 * (симптом 01.09: «Грёзы об Эдеме» в дослушанных после приветствия).
 */
function isBookCompleted(book, listenedCount, now = new Date()) {
  if (!book) {return false;}
  const totalParts = (book.parts || []).length;
  if (totalParts === 0 || listenedCount < totalParts) {return false;}
  if (book.isPartOfClub && book.clubMonth === currentClubMonthKey(now)) {
    return false;
  }
  return true;
}

/**
 * G3: разбор на полку автоматически.
 * - 'reading' — запись создаётся, только если её ещё нет (в том числе убранной
 *   участницей — removedAt): существующую не трогаем.
 * - 'read' — создаётся сразу «Прочитала», а авто-запись «Читаю» переводится в
 *   «Прочитала». Записи, которые участница переложила (source 'manual') или
 *   убрала (removedAt), не трогаются.
 * Ошибки не бросает — прогресс прослушивания важнее полки.
 */
async function autoShelf(userId, bookId, status) {
  try {
    await ShelfItem.updateOne(
      { userId, bookId },
      { $setOnInsert: { userId, bookId, status, source: 'auto', removedAt: null } },
      { upsert: true }
    );
    if (status === 'read') {
      await ShelfItem.updateOne(
        { userId, bookId, source: 'auto', removedAt: null, status: 'reading' },
        { $set: { status: 'read' } }
      );
    }
  } catch (err) {
    // 11000 — параллельный запрос успел создать запись; это не ошибка.
    if (!(err && err.code === 11000)) {
      logger.warn('Полка: автодобавление не удалось', { userId: String(userId), message: err.message });
    }
  }
}

const BOOK_FIELDS = 'title author coverImageUrl coverGradientColors coverLabel isPublished';

/**
 * Записи полки → ответ клиенту. Разборы — название, автор и обложка из Book;
 * снятые с публикации или удалённые разборы не показываем (как «Мой
 * прогресс»). Своя книга — свои поля и фото по signed URL.
 */
async function serializeShelf(items) {
  const bookIds = [...new Set(items.filter((i) => i.bookId).map((i) => String(i.bookId)))];
  const books = bookIds.length
    ? await Book.find({ _id: { $in: bookIds }, isPublished: true }).select(BOOK_FIELDS).lean()
    : [];
  const byId = new Map(books.map((b) => [String(b._id), b]));

  const out = [];
  for (const i of items) {
    if (i.removedAt) {continue;}
    const base = {
      id: String(i._id),
      status: i.status,
      source: i.source || 'manual',
      createdAt: i.createdAt || null,
      updatedAt: i.updatedAt || null,
    };
    if (i.bookId) {
      const b = byId.get(String(i.bookId));
      if (!b) {continue;}
      out.push({
        ...base,
        bookId: String(i.bookId),
        title: b.title || '',
        author: b.author || '',
        cover: {
          imageUrl: b.coverImageUrl || '',
          gradientColors: b.coverGradientColors || [],
          label: b.coverLabel || '',
        },
        photoUrl: null,
      });
    } else {
      out.push({
        ...base,
        bookId: null,
        title: i.customTitle || '',
        author: i.customAuthor || '',
        cover: null,
        photoUrl: i.photoStoragePath ? imageService.generateImageSignedUrl(i.photoStoragePath) : null,
      });
    }
  }
  return out;
}

/** Полка участницы (без убранных), новые изменения сверху. */
async function listShelf(userId) {
  const items = await ShelfItem.find({ userId, removedAt: null })
    .sort({ updatedAt: -1 })
    .lean();
  return serializeShelf(items);
}

/** Удалить файл фото полки; отсутствие файла — не ошибка. */
async function removePhoto(relPath) {
  if (!relPath) {return;}
  try {
    await fs.promises.unlink(imageService.absoluteImagePath(relPath));
  } catch (_e) {
    // файла уже нет — ничего страшного
  }
}

/**
 * A4: удаление аккаунта — все записи полки и папка с фото.
 */
async function deleteUserShelf(userId) {
  const items = await ShelfItem.find({ userId, photoStoragePath: { $ne: null } })
    .select('photoStoragePath')
    .lean();
  await Promise.all(items.map((i) => removePhoto(i.photoStoragePath)));
  try {
    await fs.promises.rm(imageService.shelfDir(userId), { recursive: true, force: true });
  } catch (_e) {
    // не критично
  }
  await ShelfItem.deleteMany({ userId });
}

module.exports = {
  currentClubMonthKey,
  isBookCompleted,
  autoShelf,
  serializeShelf,
  listShelf,
  removePhoto,
  deleteUserShelf,
};
