const path = require('path');
const fs = require('fs');
const { Router } = require('express');
const multer = require('multer');
const { z } = require('zod');
const { validate } = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');
const { success } = require('../utils/response');
const { AppError } = require('../middleware/error');
const streakService = require('../services/streak.service');
const imageService = require('../services/image.service');

/**
 * Серия (UPDATES-PLAN I3, 10.12.2026).
 *
 *   GET  /api/streak       — текущая, лучшая, заморозки, сегодня засчитано,
 *                            последние 30 дней.
 *   POST /api/streak/read  — «Сегодня читала» {pages?: 0..2000} → засчитать
 *                            день (страницы по желанию, I7 13.12).
 *   POST /api/streak/photo — фото книги за сегодня (multipart `photo`, JPEG/PNG/
 *                            WEBP/HEIC до 8 МБ) → засчитать день. Одно фото в
 *                            день, новое заменяет прежнее (I7, Анна 13.12).
 *                            До ленты (R4.5) фото видит только сама участница.
 *
 * Прослушивание с 13.12 день не засчитывает (минуты — только на экране серии).
 *
 * Сутки — по User.timezone (PATCH /api/profile {timezone}), нет → Москва.
 * Логика — services/streak.service.js.
 */
const router = Router();

router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const streak = await streakService.getStreak(req.user.userId);
    if (!streak) {
      throw new AppError('NOT_FOUND', 'Пользователь не найден', 404);
    }
    return success(res, { streak });
  } catch (err) {
    return next(err);
  }
});

const readSchema = z.object({
  pages: z.number().int().min(0, 'Не меньше 0 страниц').max(2000, 'Не больше 2000 страниц').optional(),
});

router.post('/read', validate(readSchema), async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const result = await streakService.recordRead(userId, req.body.pages || 0);
    if (!result) {
      throw new AppError('NOT_FOUND', 'Пользователь не найден', 404);
    }
    const streak = await streakService.getStreak(userId);
    return success(res, {
      newlyCounted: result.newlyCounted,
      freezeEarned: !!result.freezeEarned,
      streak,
    });
  } catch (err) {
    return next(err);
  }
});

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

router.post('/photo', uploadPhoto, async (req, res, next) => {
  try {
    const userId = req.user.userId;
    if (!req.file) {
      throw new AppError('VALIDATION_ERROR', 'Выберите фото книги', 400);
    }
    const normalized = await imageService.normalizeUpload(req.file);
    if (!normalized) {
      throw new AppError('VALIDATION_ERROR', 'Недопустимый тип файла. Разрешены JPEG, PNG, WEBP, HEIC', 400);
    }
    const dir = imageService.streakDir(userId);
    await fs.promises.mkdir(dir, { recursive: true });
    const fileName = imageService.generateImageFileName(normalized.ext);
    await fs.promises.writeFile(path.join(dir, fileName), normalized.buffer);
    const relPath = imageService.relativeStreakPath(userId, fileName);

    const result = await streakService.recordPhoto(userId, relPath);
    if (!result) {
      throw new AppError('NOT_FOUND', 'Пользователь не найден', 404);
    }
    // H7 (лента, R4.5): отсюда фото дня будет публиковаться в ленту.
    const streak = await streakService.getStreak(userId);
    return success(res, {
      newlyCounted: result.newlyCounted,
      freezeEarned: !!result.freezeEarned,
      streak,
    }, 201);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
