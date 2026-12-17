const { Router } = require('express');
const { z } = require('zod');
const mongoose = require('mongoose');
const { validate } = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');
const { requireAdmin } = require('../middleware/subscription');
const { success } = require('../utils/response');
const { AppError } = require('../middleware/error');
const { emitToClub } = require('../socket');
const User = require('../models/User');
const ClubMonth = require('../models/ClubMonth');
const ChatMessage = require('../models/ChatMessage');
const QAQuestion = require('../models/QAQuestion');
const Report = require('../models/Report');
const Quote = require('../models/Quote');
const Review = require('../models/Review');
const Book = require('../models/Book');
const { hideReview } = require('../services/review.service');
const FeedPost = require('../models/FeedPost');
const feedService = require('../services/feed.service');
const imageService = require('../services/image.service');
const { runWeeklyReports } = require('../jobs/weekly-report');
const { runMonthlyReports } = require('../jobs/monthly-report');
const pushService = require('../services/push.service');
const qaService = require('../services/qa.service');
const clubPins = require('../services/club-pins.service');

const router = Router();

// Все админ-эндпоинты требуют requireAuth + requireAdmin.
router.use(requireAuth, requireAdmin);

/* ------------------------------------------------------------------ *
 *                       МОДЕРАЦИЯ ЖАЛОБ                              *
 * ------------------------------------------------------------------ */

/**
 * GET /api/admin/reports
 * Список жалоб для рассмотрения.
 *
 * Query:
 * - status (pending/resolved/dismissed, default pending)
 * - limit (1..50, default 20)
 * - clubMonthId (опц.) — фильтр по клубу
 */
const reportsListSchema = z.object({
  status: z
    .enum(['pending', 'resolved', 'dismissed'])
    .default('pending'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  clubMonthId: z
    .string()
    .refine((s) => mongoose.Types.ObjectId.isValid(s), {
      message: 'clubMonthId должен быть валидным ObjectId',
    })
    .optional(),
});

router.get(
  '/reports',
  validate(reportsListSchema, 'query'),
  async (req, res, next) => {
    try {
      const filter = { status: req.query.status };
      if (req.query.clubMonthId) {
        filter.clubMonthId = req.query.clubMonthId;
      }

      const reports = await Report.find(filter)
        .sort({ createdAt: -1 })
        .limit(req.query.limit)
        .populate('reporterUserId', 'name avatarUrl email')
        .lean();

      // Для каждого репорта подгружаем target (сообщение или юзера).
      const enriched = await Promise.all(
        reports.map(async (r) => {
          let target = null;
          if (r.targetType === 'message') {
            target = await ChatMessage.findById(r.targetId)
              .populate('userId', 'name avatarUrl email')
              .lean();
          } else if (r.targetType === 'user' || r.targetType === 'profile') {
            target = await User.findById(r.targetId)
              .select('name avatarUrl email isBanned mutedUntil')
              .lean();
          } else if (r.targetType === 'ai_analysis') {
            // F1: жалоба на ИИ-разбор. Карточка в админке показывает
            // target.text, поэтому собираем туда цитату и сам разбор —
            // иначе Анна не увидит, на что жалуются.
            const quote = await Quote.findById(r.targetId)
              .select('text aiAnalysis')
              .lean();
            if (quote) {
              const insights =
                (quote.aiAnalysis && quote.aiAnalysis.insights) || '';
              target = {
                _id: quote._id,
                text: `Цитата: ${quote.text}\n\nРазбор ИИ: ${insights}`,
              };
            }
          } else if (r.targetType === 'review') {
            // A1: жалоба на отзыв — текст, оценка, автор, разбор.
            const review = await Review.findById(r.targetId)
              .populate('userId', 'name avatarUrl email')
              .populate('bookId', 'title')
              .lean();
            if (review) {
              const title = review.bookId ? review.bookId.title : '';
              target = {
                ...review,
                text: `Отзыв на «${title}» (${review.rating}★): ${review.text || ''}`,
              };
            }
          } else if (r.targetType === 'feed_post') {
            // Лента (H, 18.12.2026): фото, подпись, автор.
            const post = await FeedPost.findById(r.targetId)
              .populate('userId', 'name avatarUrl email')
              .lean();
            if (post) {
              const img = post.previewStoragePath || post.photoStoragePath;
              // Карточка в админке показывает target.text: подпись, а фото —
              // по imageUrl / photoUrl (открыть в браузере или в приложении).
              target = {
                _id: post._id,
                userId: post.userId,
                isHidden: post.isHidden,
                text: `Фото в ленте${post.isHidden ? ' (уже скрыто)' : ''}. `
                  + (post.caption ? `Подпись: ${post.caption}` : 'Без подписи'),
                imageUrl: img ? imageService.generateImageSignedUrl(img) : null,
                photoUrl: post.photoStoragePath
                  ? imageService.generateImageSignedUrl(post.photoStoragePath)
                  : null,
              };
            }
          }
          return { ...r, target };
        })
      );

      return success(res, { reports: enriched });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * POST /api/admin/reports/:reportId/action
 * Разрешить жалобу. Действия:
 * - hide_message: ChatMessage.isHidden=true + Socket emit
 * - hide_content: скрыть контент нового типа (A1) — отзыв
 *   (Review.isHidden=true + пересчёт рейтинга книги) или фото в ленте
 *   (FeedPost.isHidden=true, лента H)
 * - warn_user: ничего на бекенде (только пометить жалобу как resolved, push отправит push-сервис в 6.1)
 * - mute_user: User.mutedUntil = now + N дней
 * - ban_user: User.isBanned=true
 * - dismiss: пометить жалобу dismissed
 */
const reportActionSchema = z
  .object({
    action: z.enum([
      'hide_message',
      'hide_content',
      'warn_user',
      'mute_user',
      'ban_user',
      'dismiss',
    ]),
    muteDays: z.number().int().min(1).max(365).optional(),
  })
  .refine(
    (data) => data.action !== 'mute_user' || typeof data.muteDays === 'number',
    {
      message: 'Для mute_user необходим параметр muteDays',
    }
  );

router.post(
  '/reports/:reportId/action',
  validate(reportActionSchema),
  async (req, res, next) => {
    try {
      const { reportId } = req.params;
      if (!mongoose.Types.ObjectId.isValid(reportId)) {
        throw new AppError('NOT_FOUND', 'Неверный reportId', 400);
      }

      const report = await Report.findById(reportId);
      if (!report) {
        throw new AppError('NOT_FOUND', 'Жалоба не найдена', 404);
      }
      if (report.status !== 'pending') {
        throw new AppError(
          'FORBIDDEN',
          'Жалоба уже обработана',
          409
        );
      }

      const { action, muteDays } = req.body;

      // Применяем действие.
      if (action === 'hide_message' && report.targetType === 'feed_post') {
        // Кнопка «Скрыть» в карточке жалобы админки шлёт hide_message — для
        // фото в ленте это то же, что hide_content (лента H, 18.12.2026).
        const hiddenPost = await feedService.hidePost(report.targetId);
        if (!hiddenPost) {
          throw new AppError('NOT_FOUND', 'Пост не найден', 404);
        }
      } else if (action === 'hide_message') {
        if (report.targetType !== 'message') {
          throw new AppError(
            'FORBIDDEN',
            'hide_message можно применять только к жалобам на сообщение',
            400
          );
        }
        await ChatMessage.updateOne(
          { _id: report.targetId },
          { $set: { isHidden: true } }
        );
        // Эмитим скрытие всем в комнате клуба — клиенты уберут сообщение из ленты.
        if (report.clubMonthId) {
          const io = req.app.get('io');
          emitToClub(io, report.clubMonthId, 'chat:message_hidden', {
            messageId: String(report.targetId),
          });
        }
      } else if (action === 'hide_content') {
        if (report.targetType === 'feed_post') {
          const hiddenPost = await feedService.hidePost(report.targetId);
          if (!hiddenPost) {
            throw new AppError('NOT_FOUND', 'Пост не найден', 404);
          }
        } else if (report.targetType === 'review') {
          const hidden = await hideReview(report.targetId);
          if (!hidden) {
            throw new AppError('NOT_FOUND', 'Отзыв не найден', 404);
          }
        } else {
          throw new AppError(
            'FORBIDDEN',
            'hide_content применяется к жалобам на отзыв и на фото в ленте',
            400
          );
        }
      } else if (action === 'mute_user' || action === 'ban_user') {
        // Определяем целевого юзера — либо это target=user, либо автор сообщения.
        let targetUserId = null;
        if (report.targetType === 'user' || report.targetType === 'profile') {
          targetUserId = report.targetId;
        } else if (report.targetType === 'message') {
          const msg = await ChatMessage.findById(report.targetId)
            .select('userId')
            .lean();
          if (msg) targetUserId = msg.userId;
        } else if (report.targetType === 'review') {
          const review = await Review.findById(report.targetId)
            .select('userId')
            .lean();
          if (review) {
            targetUserId = review.userId;
          }
        } else if (report.targetType === 'feed_post') {
          const post = await FeedPost.findById(report.targetId)
            .select('userId')
            .lean();
          if (post) {
            targetUserId = post.userId;
          }
        }
        if (!targetUserId) {
          throw new AppError('NOT_FOUND', 'Целевой пользователь не найден', 404);
        }

        if (action === 'mute_user') {
          const mutedUntil = new Date(
            Date.now() + muteDays * 24 * 60 * 60 * 1000
          );
          await User.updateOne(
            { _id: targetUserId },
            { $set: { mutedUntil } }
          );
        } else {
          await User.updateOne(
            { _id: targetUserId },
            { $set: { isBanned: true } }
          );
        }
      }
      // warn_user / dismiss — никаких side-effect'ов на БД, только пометка report.

      report.status = action === 'dismiss' ? 'dismissed' : 'resolved';
      report.actionTaken = action;
      report.resolvedByUserId = req.user.userId;
      report.resolvedAt = new Date();
      await report.save();

      return success(res, { report });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * POST /api/admin/reviews/:reviewId/hide
 * Скрыть отзыв на разбор (UPDATES-PLAN C2): кнопка «Скрыть» у Анны в
 * приложении — без жалобы. Пересчитывает Book.rating / reviewCount.
 * Ответ: { review: { id, bookId, isHidden } }.
 */
router.post('/reviews/:reviewId/hide', async (req, res, next) => {
  try {
    const { reviewId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(reviewId)) {
      throw new AppError('NOT_FOUND', 'Неверный id отзыва', 400);
    }
    const review = await hideReview(reviewId);
    if (!review) {
      throw new AppError('NOT_FOUND', 'Отзыв не найден', 404);
    }
    return success(res, {
      review: {
        id: String(review._id),
        bookId: String(review.bookId),
        isHidden: true,
      },
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/admin/feed/:postId/hide
 * Лента (H, 18.12.2026): Анна скрывает фото кнопкой в приложении — без
 * жалобы. Скрытый пост пропадает из ленты, историй и профиля у всех.
 * Ответ: { post: { id, isHidden } }.
 */
router.post('/feed/:postId/hide', async (req, res, next) => {
  try {
    const post = await feedService.hidePost(req.params.postId);
    if (!post) {
      throw new AppError('NOT_FOUND', 'Пост не найден', 404);
    }
    return success(res, { post: { id: String(post._id), isHidden: true } });
  } catch (err) {
    return next(err);
  }
});

/* ------------------------------------------------------------------ *
 *                            Q&A ОТВЕТЫ                              *
 * ------------------------------------------------------------------ */

/**
 * GET /api/admin/qa/unanswered
 * Неотвеченные вопросы для админки (MASTER 9.4).
 *
 * Query:
 * - limit (1..50, default 50)
 */
const qaUnansweredSchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(50),
});

router.get(
  '/qa/unanswered',
  validate(qaUnansweredSchema, 'query'),
  async (req, res, next) => {
    try {
      const questions = await QAQuestion.find({ answeredAt: null })
        .sort({ createdAt: 1 }) // старые сверху — отвечать в порядке поступления
        .limit(req.query.limit)
        .populate('userId', 'name avatarUrl')
        .populate('clubMonthId', 'month year title')
        .lean();

      return success(res, {
        questions: questions.map((q) => qaService.serializeQuestion(q, req.user.userId)),
      });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * POST /api/admin/qa/:questionId/answer
 * Ответить на вопрос / сменить статус (D4, 13.11.2026).
 *
 * Body: { answerText?, status?: 'podcast'|'answered' }
 * - без status — как раньше: answerText обязателен, уже отвеченный → 409;
 * - status 'answered' — ответ текстом (answerText обязателен, если ответа
 *   ещё нет), повтор — правка текста без пуша;
 * - status 'podcast' — «Анна возьмёт ваш вопрос в подкаст».
 * Пуш автору (type qa_answer, + лента Notification) — только при смене
 * статуса. Логика — qa.service.setQuestionStatus (общая с приложением).
 */
const qaAnswerSchema = z
  .object({
    answerText: z.string().min(1).max(5000).trim().optional(),
    status: z.enum(['podcast', 'answered']).optional(),
  })
  .refine((b) => b.status || b.answerText, {
    message: 'Нужен answerText',
    path: ['answerText'],
  });

router.post(
  '/qa/:questionId/answer',
  validate(qaAnswerSchema),
  async (req, res, next) => {
    try {
      const { questionId } = req.params;
      await qaService.setQuestionStatus({
        questionId,
        status: req.body.status || 'answered',
        answerText: req.body.answerText,
        adminId: req.user.userId,
        legacy: !req.body.status,
      });

      const question = await qaService.findQuestionForResponse(
        questionId,
        req.user.userId
      );
      return success(res, { question });
    } catch (err) {
      return next(err);
    }
  }
);

/* ------------------------------------------------------------------ *
 *                       ЗАКРЕПЛЁННОЕ СООБЩЕНИЕ                       *
 * ------------------------------------------------------------------ */

/**
 * POST /api/admin/club-months/:clubMonthId/pin
 * Закрепить сообщение в чате клуба (CH1: добавляется к закрепам, до 20).
 *
 * Body: { messageId }
 *
 * Эмитит chat:pin_changed в комнату. messageId=null → снять все закрепы.
 */
const pinSchema = z.object({
  messageId: z
    .string()
    .refine((s) => s === null || mongoose.Types.ObjectId.isValid(s), {
      message: 'messageId должен быть валидным ObjectId или null',
    })
    .nullable(),
});

router.post(
  '/club-months/:clubMonthId/pin',
  validate(pinSchema),
  async (req, res, next) => {
    try {
      const { clubMonthId } = req.params;
      if (!mongoose.Types.ObjectId.isValid(clubMonthId)) {
        throw new AppError('NOT_FOUND', 'Неверный clubMonthId', 400);
      }

      const club = await ClubMonth.findById(clubMonthId);
      if (!club) {
        throw new AppError('NOT_FOUND', 'Клуб не найден', 404);
      }

      const newPinId = req.body.messageId;

      // Если новый закреп — проверяем что сообщение из этого клуба.
      if (newPinId) {
        const message = await ChatMessage.findById(newPinId)
          .select('clubMonthId isHidden deletedAt')
          .lean();
        if (!message || !message.clubMonthId.equals(club._id)) {
          throw new AppError(
            'NOT_FOUND',
            'Сообщение для закрепа не найдено в этом клубе',
            404
          );
        }
        if (message.isHidden || message.deletedAt) {
          throw new AppError(
            'FORBIDDEN',
            'Нельзя закрепить скрытое или удалённое сообщение',
            400
          );
        }
      }

      // CH1: закреп добавляется к списку; null — снять все закрепы.
      const ids = newPinId
        ? await clubPins.addPin(club._id, newPinId)
        : await clubPins.clearPins(club._id);
      const payload = clubPins.pinPayload(ids);

      const io = req.app.get('io');
      emitToClub(io, club._id, 'chat:pin_changed', payload);

      return success(res, payload);
    } catch (err) {
      return next(err);
    }
  }
);

/* ------------------------------------------------------------------ *
 *                РУЧНОЙ ЗАПУСК ОТЧЁТОВ (тест/catch-up)              *
 * ------------------------------------------------------------------ */

/**
 * POST /api/admin/reports/weekly/run
 * POST /api/admin/reports/monthly/run
 *
 * Запуск генерации отчётов за прошедший период.
 * Body:
 * - userId (опц.) — только для одного пользователя (тест);
 * - force (опц., по умолчанию true) — генерировать заново, без порога/регистрации.
 *
 * С userId — выполняется синхронно и возвращает { generated }.
 * Без userId — по всем юзерам в фоне (может быть долго), возвращает { started: true }.
 */
const runReportsSchema = z.object({
  userId: z
    .string()
    .refine((s) => mongoose.Types.ObjectId.isValid(s), {
      message: 'userId должен быть валидным ObjectId',
    })
    .optional(),
  force: z.boolean().optional(),
});

router.post(
  '/reports/weekly/run',
  validate(runReportsSchema),
  async (req, res, next) => {
    try {
      const userId = req.body.userId || null;
      const force = req.body.force !== undefined ? req.body.force : true;

      if (userId) {
        const generated = await runWeeklyReports({ force, userId });
        return success(res, { generated });
      }

      runWeeklyReports({ force }).catch(() => {});
      return success(res, { started: true });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/reports/monthly/run',
  validate(runReportsSchema),
  async (req, res, next) => {
    try {
      const userId = req.body.userId || null;
      const force = req.body.force !== undefined ? req.body.force : true;

      if (userId) {
        const generated = await runMonthlyReports({ force, userId });
        return success(res, { generated });
      }

      runMonthlyReports({ force }).catch(() => {});
      return success(res, { started: true });
    } catch (err) {
      return next(err);
    }
  }
);

/* ------------------------------------------------------------------ *
 *                        НОВОСТИ / АНОНСЫ                            *
 * ------------------------------------------------------------------ */

/**
 * POST /api/admin/news
 * Разослать новость/анонс (напр. старт сезона). Пишется в ленту 4.30 всем
 * адресатам (история), push шлётся тем, у кого включена настройка news.
 *
 * Body:
 * - title, body — текст новости;
 * - audience ('all' | 'subscribers' | 'season' | 'tier2', default 'all'); tier2 —
 *   участницы с Тарифом 2 на текущий клуб (03.11.2026);
 * - platform ('all' | 'ios' | 'android', default 'all');
 * - data (опц.) — полезная нагрузка для навигации по тапу.
 *
 * Пуш о покупке (UPDATES-PLAN K1/K3, 15.11.2026) — если задан target:
 * - target { kind: 'book'|'club'|'season'|'paywall', id? } (id — bookSlug
 *   для book, обязателен); data → { type:'purchase', targetKind, targetId? };
 * - уходит ТОЛЬКО тем, у кого pushSettings.offers === true (Apple 4.5.4);
 * - body — текст для iPhone; androidBody (опц.) — нейтральный текст для
 *   Android без призыва купить; пуст → на Android не отправляется (Google
 *   Payments policy);
 * - audience дополнительно: 'no_current_club' (нет доступа к текущему клубу:
 *   нет ключа месяца в clubMonthsEntitled и не admin), 'not_bought_book'
 *   (только с target.kind 'book': книги нет в purchasedBooks). tier2 с target
 *   нельзя — это служебный канал.
 */
const newsSchema = z
  .object({
    title: z.string().min(1).max(120).trim(),
    body: z.string().min(1).max(1000).trim(),
    audience: z
      .enum(['all', 'subscribers', 'season', 'tier2', 'no_current_club', 'not_bought_book'])
      .default('all'),
    platform: z.enum(['all', 'ios', 'android']).default('all'),
    data: z.record(z.any()).optional(),
    target: z
      .object({
        kind: z.enum(['book', 'club', 'season', 'paywall']),
        id: z.string().trim().max(200).optional(),
      })
      .optional(),
    androidBody: z.string().max(1000).trim().optional(),
  })
  .superRefine((b, ctx) => {
    const purchaseOnly = ['no_current_club', 'not_bought_book'];
    if (!b.target && purchaseOnly.includes(b.audience)) {
      ctx.addIssue({ code: 'custom', path: ['target'], message: 'Для этой аудитории нужна цель' });
    }
    if (b.target && b.audience === 'tier2') {
      ctx.addIssue({ code: 'custom', path: ['audience'], message: 'Тариф 2 — без цели покупки' });
    }
    if (b.target && b.target.kind === 'book' && !b.target.id) {
      ctx.addIssue({ code: 'custom', path: ['target', 'id'], message: 'Укажите bookSlug разбора' });
    }
    if (b.audience === 'not_bought_book' && (!b.target || b.target.kind !== 'book')) {
      ctx.addIssue({ code: 'custom', path: ['audience'], message: '«Не купили разбор» — только с целью «разбор»' });
    }
  });

/** Клуб текущего месяца (startsAt <= now <= endsAt) или null. */
async function findCurrentClub() {
  const now = new Date();
  return ClubMonth.findOne({ startsAt: { $lte: now }, endsAt: { $gte: now } })
    .select('year month startsAt endsAt')
    .lean();
}

router.post('/news', validate(newsSchema), async (req, res, next) => {
  try {
    const { title, body, audience, platform, target } = req.body;

    if (target) {
      let bookId = null;
      if (target.kind === 'book') {
        const book = await Book.findOne({ bookSlug: target.id }).select('_id').lean();
        if (!book) {
          throw new AppError('NOT_FOUND', `Разбор «${target.id}» не найден`, 404);
        }
        bookId = book._id;
      }
      const currentClub = audience === 'no_current_club' ? await findCurrentClub() : null;
      const result = await pushService.sendPurchase({
        audience,
        platform,
        target,
        currentClub,
        bookId,
        title,
        body,
        androidBody: req.body.androidBody || '',
      });
      return success(res, result);
    }

    let tier2Club = null;
    if (audience === 'tier2') {
      tier2Club = await findCurrentClub();
      if (!tier2Club) {
        throw new AppError('NO_CURRENT_CLUB', 'Клуб текущего месяца не заведён — некому отправить', 400);
      }
    }
    const result = await pushService.sendNews({
      audience,
      platform,
      tier2Club,
      title,
      body,
      data: req.body.data || {},
    });
    return success(res, result);
  } catch (err) {
    return next(err);
  }
});

/* ------------------------------------------------------------------ *
 *                        СТАТИСТИКА                                  *
 * ------------------------------------------------------------------ */

/**
 * GET /api/admin/stats
 * Базовая статистика (MASTER 9.2).
 */
router.get('/stats', async (_req, res, next) => {
  try {
    const [
      totalUsers,
      activeSubscribers,
      totalMessages,
      pendingReports,
      unansweredQuestions,
    ] = await Promise.all([
      User.countDocuments({ isDeleted: false }),
      User.countDocuments({
        subscriptionStatus: { $in: ['basic', 'premium'] },
        subscriptionExpiresAt: { $gt: new Date() },
      }),
      ChatMessage.countDocuments({ deletedAt: null }),
      Report.countDocuments({ status: 'pending' }),
      QAQuestion.countDocuments({ answeredAt: null }),
    ]);

    return success(res, {
      totalUsers,
      activeSubscribers,
      totalMessages,
      pendingReports,
      unansweredQuestions,
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
