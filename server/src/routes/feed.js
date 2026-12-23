const { Router } = require('express');
const multer = require('multer');
const { z } = require('zod');
const { validate } = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');
const { success } = require('../utils/response');
const { AppError } = require('../middleware/error');
const imageService = require('../services/image.service');
const feedService = require('../services/feed.service');

/**
 * Лента фото на Главной (UPDATES-PLAN H, 18.12.2026). Логика —
 * services/feed.service.js.
 *
 *   GET    /api/feed?cursor&userId — лента по 20, от новых к старым; userId —
 *                                    фото одной участницы (её профиль)
 *   GET    /api/feed/stories       — истории: фото за 24 ч, по людям
 *   POST   /api/feed               — фото (multipart: photo, preview?, caption?,
 *                                    bookId? | shelfItemId?, width?, height?)
 *   POST   /api/feed/:id/like      — реакция {emoji}: поставить / сменить / снять
 *   DELETE /api/feed/:id           — удалить свой пост
 *
 * Жалоба — POST /api/reports {targetType: 'feed_post'}; скрыть пост Анне —
 * POST /api/admin/feed/:id/hide. Только после регистрации (H6).
 */
const router = Router();

router.use(requireAuth);

const listSchema = z.object({
  cursor: z.string().trim().max(60).optional(),
  userId: z.string().trim().max(40).optional(),
});

router.get('/', validate(listSchema, 'query'), async (req, res, next) => {
  try {
    const page = await feedService.listFeed(req.user.userId, {
      cursor: req.query.cursor || null,
      userId: req.query.userId || null,
    });
    return success(res, page);
  } catch (err) {
    return next(err);
  }
});

router.get('/stories', async (req, res, next) => {
  try {
    const stories = await feedService.listStories(req.user.userId);
    return success(res, { stories });
  } catch (err) {
    return next(err);
  }
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: imageService.MAX_FILE_SIZE_BYTES, files: 2 },
});

function uploadPhotos(req, res, next) {
  upload.fields([{ name: 'photo', maxCount: 1 }, { name: 'preview', maxCount: 1 }])(req, res, (err) => {
    if (!err) {return next();}
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return next(new AppError('VALIDATION_ERROR', 'Файл больше 8 МБ', 400));
    }
    return next(new AppError('VALIDATION_ERROR', 'Ошибка загрузки файла', 400));
  });
}

/** Файлы из upload.fields (или upload.single('photo') — у серии). */
function filesOf(req) {
  const f = req.files || {};
  return {
    photo: (f.photo && f.photo[0]) || req.file || null,
    preview: (f.preview && f.preview[0]) || null,
  };
}

// multipart: поля приходят строками.
const publishSchema = z.object({
  caption: z.string().max(feedService.CAPTION_MAX, `Подпись — до ${feedService.CAPTION_MAX} символов`)
    .optional().default(''),
  bookId: z.string().trim().max(40).optional(),
  shelfItemId: z.string().trim().max(40).optional(),
  width: z.string().trim().max(6).optional(),
  height: z.string().trim().max(6).optional(),
});

router.post('/', uploadPhotos, validate(publishSchema), async (req, res, next) => {
  try {
    const { photo, preview } = filesOf(req);
    const { post, mark } = await feedService.publishPhoto(req.user.userId, {
      photo,
      preview,
      caption: req.body.caption,
      bookId: req.body.bookId || null,
      shelfItemId: req.body.shelfItemId || null,
      width: req.body.width,
      height: req.body.height,
      source: 'feed',
    });
    return success(res, {
      post,
      newlyCounted: !!(mark && mark.newlyCounted),
      freezeEarned: !!(mark && mark.freezeEarned),
    }, 201);
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/like', async (req, res, next) => {
  try {
    // Тело {emoji} — смайл из набора чата (23.12.2026); без тела — ❤️.
    const raw = req.body && req.body.emoji;
    const emoji = typeof raw === 'string' && raw ? raw : '❤️';
    const result = await feedService.toggleLike(req.user.userId, req.params.id, emoji);
    return success(res, result);
  } catch (err) {
    return next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const result = await feedService.deleteOwnPost(req.user.userId, req.params.id);
    return success(res, result);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
module.exports.uploadPhotos = uploadPhotos;
module.exports.filesOf = filesOf;
