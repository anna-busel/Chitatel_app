const { Router } = require('express');
const { z } = require('zod');
const { validate } = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');
const { success } = require('../utils/response');
const { AppError } = require('../middleware/error');
const streakService = require('../services/streak.service');

/**
 * Серия (UPDATES-PLAN I3, 10.12.2026).
 *
 *   GET  /api/streak       — текущая, лучшая, заморозки, сегодня засчитано,
 *                            последние 30 дней.
 *   POST /api/streak/read  — «Сегодня читала» {pages: 1..2000} → засчитать день.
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
  pages: z.number().int().min(1, 'Минимум 1 страница').max(2000, 'Не больше 2000 страниц'),
});

router.post('/read', validate(readSchema), async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const result = await streakService.recordRead(userId, req.body.pages);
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

module.exports = router;
