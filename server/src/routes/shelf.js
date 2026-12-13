const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const { Router } = require('express');
const { z } = require('zod');
const multer = require('multer');
const { validate } = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');
const { success } = require('../utils/response');
const { AppError } = require('../middleware/error');
const imageService = require('../services/image.service');
const shelfService = require('../services/shelf.service');
const User = require('../models/User');
const ShelfItem = require('../models/ShelfItem');
const Book = require('../models/Book');

/**
 * Полка (UPDATES-PLAN G2, 10.12.2026). Решение: «Читаю / Прочитала /
 * Планирую»; любая книга, с фото; разборы добавляются автоматически (G3,
 * routes/progress.js).
 *
 *   GET    /api/shelf          — моя полка
 *   POST   /api/shelf          — своя книга (multipart: title, author?, status,
 *                                photo? — JPEG/PNG/WEBP/HEIC до 8 МБ, image.service)
 *   POST   /api/shelf/books    — {bookId, status} — разбор из каталога приложения
 *                                (13.12: выбор «из разборов приложения», решение Гиорги)
 *   PATCH  /api/shelf/:id      — {status} — переложить на другую полку
 *   DELETE /api/shelf/:id      — убрать с полки
 *
 * Полка другой участницы — внутри GET /api/users/:id/profile (F5).
 *
 * Своя книга с фото — пользовательский контент: публиковать можно только
 * после принятия правил сообщества (A3, 403 UGC_RULES_REQUIRED), забаненной —
 * нельзя. Жалоба на фото — на профиль (POST /api/reports, targetType profile).
 * Всё стирается вместе с аккаунтом (A4).
 *
 * Переложенный или убранный участницей разбор больше не трогается
 * автодобавлением: PATCH ставит source 'manual', DELETE у разбора оставляет
 * запись с removedAt (в выдаче её нет).
 */
const router = Router();

router.use(requireAuth);

const STATUSES = ['reading', 'read', 'planned'];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: imageService.MAX_FILE_SIZE_BYTES },
});

function uploadPhoto(req, res, next) {
  upload.single('photo')(req, res, (err) => {
    if (!err) {return next();}
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return next(new AppError('VALIDATION_ERROR', 'Файл больше 8 МБ', 400));
    }
    return next(new AppError('VALIDATION_ERROR', 'Ошибка загрузки файла', 400));
  });
}

function assertObjectId(id) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError('NOT_FOUND', 'Книга на полке не найдена', 404);
  }
}

router.get('/', async (req, res, next) => {
  try {
    const items = await shelfService.listShelf(req.user.userId);
    return success(res, { items });
  } catch (err) {
    return next(err);
  }
});

// multipart: поля приходят строками.
const createSchema = z.object({
  title: z.string().trim().min(1, 'Укажите название').max(200, 'Название — до 200 символов'),
  author: z.string().trim().max(200, 'Автор — до 200 символов').optional().default(''),
  status: z.enum(STATUSES, { errorMap: () => ({ message: 'Выберите полку' }) }),
});

router.post('/', uploadPhoto, validate(createSchema), async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const user = await User.findById(userId).select('isDeleted isBanned ugcRulesAcceptedAt').lean();
    if (!user || user.isDeleted) {
      throw new AppError('UNAUTHORIZED', 'Пользователь не найден', 401);
    }
    if (user.isBanned) {
      throw new AppError('FORBIDDEN', 'Ваш аккаунт заблокирован за нарушение правил', 403);
    }
    if (!user.ugcRulesAcceptedAt) {
      throw new AppError('UGC_RULES_REQUIRED', 'Перед публикацией примите правила сообщества', 403);
    }

    let photoStoragePath = null;
    if (req.file) {
      const normalized = await imageService.normalizeUpload(req.file);
      if (!normalized) {
        throw new AppError('VALIDATION_ERROR', 'Недопустимый тип файла. Разрешены JPEG, PNG, WEBP, HEIC', 400);
      }
      const dir = imageService.shelfDir(userId);
      await fs.promises.mkdir(dir, { recursive: true });
      const fileName = imageService.generateImageFileName(normalized.ext);
      await fs.promises.writeFile(path.join(dir, fileName), normalized.buffer);
      photoStoragePath = imageService.relativeShelfPath(userId, fileName);
    }

    let item;
    try {
      item = await ShelfItem.create({
        userId,
        status: req.body.status,
        bookId: null,
        customTitle: req.body.title,
        customAuthor: req.body.author || '',
        photoStoragePath,
        source: 'manual',
      });
    } catch (err) {
      await shelfService.removePhoto(photoStoragePath);
      throw err;
    }
    // H4 (лента, R5): здесь событие «добавила книгу на полку».

    const [serialized] = await shelfService.serializeShelf([
      item.toObject ? item.toObject() : item,
    ]);
    return success(res, { item: serialized }, 201);
  } catch (err) {
    return next(err);
  }
});

// 13.12.2026: разбор из каталога на полку вручную. Своего контента здесь нет —
// правила сообщества не нужны. Если разбор уже на полке — перекладываем; если
// участница его раньше убрала (removedAt) — возвращаем. Запись становится
// 'manual', автодобавление её больше не трогает.
const addBookSchema = z.object({
  bookId: z.string().trim().min(1, 'Выберите разбор'),
  status: z.enum(STATUSES, { errorMap: () => ({ message: 'Выберите полку' }) }),
});

router.post('/books', validate(addBookSchema), async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const { bookId, status } = req.body;
    if (!mongoose.Types.ObjectId.isValid(bookId)) {
      throw new AppError('NOT_FOUND', 'Разбор не найден', 404);
    }
    const book = await Book.findOne({ _id: bookId, isPublished: true }).select('_id').lean();
    if (!book) {
      throw new AppError('NOT_FOUND', 'Разбор не найден', 404);
    }
    let item;
    try {
      item = await ShelfItem.findOneAndUpdate(
        { userId, bookId: book._id },
        {
          $set: { status, source: 'manual', removedAt: null },
          $setOnInsert: { userId, bookId: book._id },
        },
        { upsert: true, new: true }
      ).lean();
    } catch (err) {
      if (!(err && err.code === 11000)) {throw err;}
      // Параллельный запрос успел создать запись — обновляем её.
      item = await ShelfItem.findOneAndUpdate(
        { userId, bookId: book._id },
        { $set: { status, source: 'manual', removedAt: null } },
        { new: true }
      ).lean();
    }
    const [serialized] = await shelfService.serializeShelf([item]);
    return success(res, { item: serialized || null }, 201);
  } catch (err) {
    return next(err);
  }
});

const patchSchema = z.object({
  status: z.enum(STATUSES, { errorMap: () => ({ message: 'Выберите полку' }) }),
});

router.patch('/:id', validate(patchSchema), async (req, res, next) => {
  try {
    assertObjectId(req.params.id);
    const item = await ShelfItem.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.userId, removedAt: null },
      { $set: { status: req.body.status, source: 'manual' } },
      { new: true }
    ).lean();
    if (!item) {
      throw new AppError('NOT_FOUND', 'Книга на полке не найдена', 404);
    }
    const [serialized] = await shelfService.serializeShelf([item]);
    return success(res, { item: serialized || null });
  } catch (err) {
    return next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    assertObjectId(req.params.id);
    const userId = req.user.userId;
    const item = await ShelfItem.findOne({ _id: req.params.id, userId, removedAt: null }).lean();
    if (!item) {
      throw new AppError('NOT_FOUND', 'Книга на полке не найдена', 404);
    }
    if (item.bookId) {
      // Разбор: оставляем отметку, чтобы автодобавление его не вернуло.
      await ShelfItem.updateOne(
        { _id: item._id },
        { $set: { removedAt: new Date(), source: 'manual' } }
      );
    } else {
      await ShelfItem.deleteOne({ _id: item._id });
      await shelfService.removePhoto(item.photoStoragePath);
    }
    return success(res, { deleted: true, id: String(item._id) });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
