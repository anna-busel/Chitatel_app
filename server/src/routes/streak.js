const { Router } = require('express');
const { z } = require('zod');
const { validate } = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');
const { success } = require('../utils/response');
const { AppError } = require('../middleware/error');
const streakService = require('../services/streak.service');
const feedService = require('../services/feed.service');
const feedRoutes = require('./feed');

/**
 * Серия (UPDATES-PLAN I3, 10.12.2026).
 *
 *   GET  /api/streak       — текущая, лучшая, заморозки, сегодня засчитано,
 *                            последние 30 дней.
 *   POST /api/streak/read  — «Сегодня читала» {pages?: 0..2000} → засчитать
 *                            день (страницы по желанию, I7 13.12).
 *   POST /api/streak/photo — фото книги за сегодня (multipart `photo` и
 *                            необязательное `preview`, JPEG/PNG/WEBP/HEIC до
 *                            8 МБ) → засчитать день (I7, Анна 13.12). С 18.12
 *                            фото публикуется в ленту (H7, feed.service).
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

// I7 + H7 (18.12.2026): фото дня публикуется в ленту (решение 13.12: «с
// лентой публикуется в ленту»). Те же правила, что у ленты: правила
// сообщества, без бана и мьюта, до 10 фото в сутки. Файлы — как у поста
// ленты (photo и необязательное preview), день засчитывает feed.service.
router.post('/photo', feedRoutes.uploadPhotos, async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const { photo, preview } = feedRoutes.filesOf(req);
    if (!photo) {
      throw new AppError('VALIDATION_ERROR', 'Выберите фото книги', 400);
    }
    const { post, mark } = await feedService.publishPhoto(userId, {
      photo,
      preview,
      caption: typeof req.body.caption === 'string' ? req.body.caption : '',
      source: 'streak',
    });
    const streak = await streakService.getStreak(userId);
    return success(res, {
      newlyCounted: !!(mark && mark.newlyCounted),
      freezeEarned: !!(mark && mark.freezeEarned),
      post,
      streak,
    }, 201);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
