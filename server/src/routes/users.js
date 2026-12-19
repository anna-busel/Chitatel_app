const { Router } = require('express');
const mongoose = require('mongoose');
const { z } = require('zod');
const { validate } = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');
const { success } = require('../utils/response');
const { AppError } = require('../middleware/error');
const User = require('../models/User');
const follows = require('../services/follow.service');
const Report = require('../models/Report');
const Quote = require('../models/Quote');
const Book = require('../models/Book');
const { listShelf } = require('../services/shelf.service');
const { effectiveStreak } = require('../services/streak.service');

/**
 * Блокировка участника участником + жалоба на пользователя (Фаза 6, A1).
 *
 * 🔴 Apple Guideline 1.2 (UGC): пользователь обязан иметь возможность
 * пожаловаться на контент И заблокировать автора. Раньше в проекте была
 * только жалоба на сообщение (club.js) — блокировки не было вовсе.
 *
 * Эндпоинты:
 *   POST   /api/users/:id/block    — заблокировать
 *   DELETE /api/users/:id/block    — разблокировать
 *   GET    /api/users/blocked      — список заблокированных (экран в профиле)
 *   POST   /api/users/:id/report   — пожаловаться на пользователя целиком
 *   GET    /api/users/:id/profile  — профиль участницы (F5)
 *
 * Что даёт блокировка: сообщения заблокированного не приходят в выдаче чата
 * (GET /api/club/chat, /chat/context, pinnedMessage, reply-снапшоты — фильтр
 * в club.js) и скрываются на клиенте при доставке по WebSocket.
 *
 * Ограничения (осознанные):
 * - нельзя заблокировать себя;
 * - нельзя заблокировать администратора (Анну, автора клуба) — иначе участница
 *   потеряет разборы, ответы и закреплённое сообщение и решит, что клуб сломан.
 *   Решение согласовано 12.07.2026.
 */
const router = Router();

router.use(requireAuth);

/** Валидный ObjectId или 400. */
function assertObjectId(id) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError('NOT_FOUND', 'Неверный id пользователя', 400);
  }
}

/**
 * GET /api/users/blocked
 * Список заблокированных (для экрана «Заблокированные» в профиле).
 * Отдаёт минимум: id, имя, аватар.
 */
router.get('/blocked', async (req, res, next) => {
  try {
    const me = await User.findById(req.user.userId)
      .select('blockedUsers')
      .populate('blockedUsers', 'name avatarUrl')
      .lean();

    if (!me) {
      throw new AppError('NOT_FOUND', 'Пользователь не найден', 404);
    }

    const blocked = (me.blockedUsers || []).map((u) => ({
      id: u._id,
      name: u.name || 'Участница',
      avatarUrl: u.avatarUrl || null,
    }));

    return success(res, { blocked });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/users/:id/profile
 * Профиль участницы (F5, 30.11.2026). Видят все зарегистрированные (решение
 * Анны 26.10). Блокировка в любую сторону, удалённый, забаненный или
 * служебный аккаунт (staffOnly) → 404. Отдаёт: имя, аватар, «о себе», число
 * друзей, статус дружбы со мной и публичные цитаты (без ИИ-анализа).
 * Полка, фото и серия добавятся с G, H, I.
 *
 * 10.12.2026 (G2, I): shelf — полка участницы (как GET /api/shelf, без
 * убранных и снятых с публикации разборов), readCount — книг на полке
 * «Прочитала», streakCurrent — серия на сейчас (пропуски без заморозки
 * учтены, даже если ночной пересчёт ещё не прошёл). Фото ленты — с H.
 *
 * 05.12.2026 (вид профиля): joinedAt — дата регистрации («С нами с …»),
 * clubSince — первый месяц клуба «YYYY-MM» («В клубе с …», у Анны нет);
 * city — только при showCity (включает сама в «Редактировать профиль»);
 * friendsPreview — до 3 друзей для строки под именем (сначала с фото, потом
 * недавние; заблокированные мной и меня, удалённые, забаненные и служебные —
 * пропускаются); у цитаты из каталога — обложка книги (cover).
 *
 * 19.12.2026 (подписки вместо друзей): followersCount, followingCount,
 * followersPreview (до 3 подписчиц, сначала с фото), iFollow — я подписана,
 * followsMe — она подписана на меня. friendsCount, friendsPreview и
 * friendship оставлены для приложения 1.0.7: друзья = взаимные подписки.
 */
const QUOTES_LIMIT = 30;

/** Первый месяц клуба «YYYY-MM» из ключей clubMonthsEntitled («2026-7»), иначе null. */
function clubSince(keys) {
  let best = null;
  for (const k of keys || []) {
    const m = /^(\d{4})-(\d{1,2})$/.exec(String(k));
    if (!m) {continue;}
    const v = Number(m[1]) * 12 + Number(m[2]);
    if (best === null || v < best.v) {best = { v, s: `${m[1]}-${String(m[2]).padStart(2, '0')}` };}
  }
  return best ? best.s : null;
}

/** Обложки книг каталога для цитат: bookId → { imageUrl, gradientColors, label }. */
async function quoteCovers(quotes) {
  const ids = [...new Set(quotes.filter((q) => q.bookId).map((q) => String(q.bookId)))];
  if (!ids.length) {return new Map();}
  const books = await Book.find({ _id: { $in: ids } })
    .select('coverImageUrl coverGradientColors coverLabel')
    .lean();
  return new Map(books.map((b) => [String(b._id), {
    imageUrl: b.coverImageUrl || '',
    gradientColors: b.coverGradientColors || [],
    label: b.coverLabel || '',
  }]));
}

/** Статус «дружбы» для приложения 1.0.7: взаимная подписка = друзья. */
function friendshipStatus(rel) {
  if (rel.iFollow && rel.followsMe) {return { status: 'friends', requestId: null };}
  if (rel.iFollow) {return { status: 'outgoing', requestId: rel.myFollowId };}
  if (rel.followsMe) {return { status: 'incoming', requestId: rel.theirFollowId };}
  return { status: 'none', requestId: null };
}

router.get('/:id/profile', async (req, res, next) => {
  try {
    const targetId = req.params.id;
    assertObjectId(targetId);
    const meId = String(req.user.userId);

    const [me, target] = await Promise.all([
      User.findById(meId).select('blockedUsers').lean(),
      User.findById(targetId)
        .select('name avatarUrl bio role isDeleted isBanned staffOnly blockedUsers createdAt clubMonthsEntitled city showCity '
          + 'streakCurrent streakBest streakFreezes streakLastDate timezone')
        .lean(),
    ]);
    const blockedEitherWay =
      target &&
      (((me && me.blockedUsers) || []).some((id) => String(id) === targetId) ||
        (target.blockedUsers || []).some((id) => String(id) === meId));
    if (!target || target.isDeleted || target.isBanned || target.staffOnly || blockedEitherWay) {
      throw new AppError('NOT_FOUND', 'Пользователь не найден', 404);
    }

    const isMe = targetId === meId;
    const [cnt, rel, mutual, quotes, shelf] = await Promise.all([
      follows.counts(targetId),
      isMe ? null : follows.relation(meId, targetId),
      follows.mutualIds(targetId),
      Quote.find({ userId: targetId, isPublic: true })
        .select('text author bookTitle bookId createdAt')
        .sort({ createdAt: -1 })
        .limit(QUOTES_LIMIT)
        .lean(),
      listShelf(targetId),
    ]);
    const meBlocked = new Set(((me && me.blockedUsers) || []).map(String));
    const [preview, covers] = await Promise.all([
      cnt.followersCount > 0 ? follows.followersPreview(targetId, meBlocked, meId) : [],
      quoteCovers(quotes),
    ]);

    return success(res, {
      profile: {
        id: targetId,
        name: target.name || '',
        avatarUrl: target.avatarUrl || null,
        bio: target.bio || '',
        isAdmin: target.role === 'admin',
        isMe,
        city: target.showCity && target.city ? String(target.city).trim() || null : null,
        joinedAt: target.createdAt || null,
        clubSince: target.role === 'admin' ? null : clubSince(target.clubMonthsEntitled),
        followersCount: cnt.followersCount,
        followingCount: cnt.followingCount,
        followersPreview: preview,
        iFollow: Boolean(rel && rel.iFollow),
        followsMe: Boolean(rel && rel.followsMe),
        // Для приложения 1.0.7 (раздел «Друзья»): друзья = взаимные подписки.
        friendsCount: mutual.length,
        friendsPreview: preview,
        friendship: isMe ? { status: 'me', requestId: null } : friendshipStatus(rel),
        readCount: shelf.filter((i) => i.status === 'read').length,
        streakCurrent: effectiveStreak(target),
        shelf,
        quotes: quotes.map((q) => ({
          id: String(q._id),
          text: q.text,
          author: q.author || null,
          bookTitle: q.bookTitle || null,
          bookId: q.bookId ? String(q.bookId) : null,
          cover: (q.bookId && covers.get(String(q.bookId))) || null,
          createdAt: q.createdAt,
        })),
      },
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/users/:id/block
 * Заблокировать участника. Идемпотентно ($addToSet).
 */
router.post('/:id/block', async (req, res, next) => {
  try {
    const targetId = req.params.id;
    assertObjectId(targetId);

    if (targetId === String(req.user.userId)) {
      throw new AppError('VALIDATION_ERROR', 'Нельзя заблокировать себя', 400);
    }

    const target = await User.findById(targetId).select('role isDeleted').lean();
    if (!target || target.isDeleted) {
      throw new AppError('NOT_FOUND', 'Пользователь не найден', 404);
    }

    // Автора клуба блокировать нельзя — иначе пропадут разборы и ответы Анны.
    if (target.role === 'admin') {
      throw new AppError(
        'VALIDATION_ERROR',
        'Автора клуба заблокировать нельзя',
        400
      );
    }

    await User.updateOne(
      { _id: req.user.userId },
      { $addToSet: { blockedUsers: targetId } }
    );
    // 19.12.2026: блокировка снимает подписки в обе стороны (было: рвёт дружбу);
    // открытые приложения обеих перечитывают подписки.
    await follows.breakBetween(req.user.userId, targetId, (req.app && req.app.get && req.app.get('io')) || null);

    return success(res, { blocked: true, userId: targetId });
  } catch (err) {
    return next(err);
  }
});

/**
 * DELETE /api/users/:id/block
 * Разблокировать участника. Идемпотентно ($pull).
 */
router.delete('/:id/block', async (req, res, next) => {
  try {
    const targetId = req.params.id;
    assertObjectId(targetId);

    await User.updateOne(
      { _id: req.user.userId },
      { $pull: { blockedUsers: new mongoose.Types.ObjectId(targetId) } }
    );

    return success(res, { blocked: false, userId: targetId });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/users/:id/report
 * Жалоба на пользователя целиком (не на конкретное сообщение).
 * Body: { reason, comment? }
 *
 * Жалоба на сообщение живёт отдельно — POST /api/club/chat/:id/report.
 * Обе попадают в одну коллекцию Report и разбираются в админке (A5).
 */
const reportSchema = z.object({
  reason: z.enum(['spam', 'inappropriate', 'offensive', 'copyright', 'other']),
  comment: z.string().max(500).optional(),
});

router.post('/:id/report', validate(reportSchema), async (req, res, next) => {
  try {
    const targetId = req.params.id;
    assertObjectId(targetId);

    if (targetId === String(req.user.userId)) {
      throw new AppError('VALIDATION_ERROR', 'Нельзя пожаловаться на себя', 400);
    }

    const target = await User.findById(targetId).select('isDeleted').lean();
    if (!target || target.isDeleted) {
      throw new AppError('NOT_FOUND', 'Пользователь не найден', 404);
    }

    const { reason, comment } = req.body;

    let report;
    try {
      report = await Report.create({
        reporterUserId: req.user.userId,
        targetType: 'user',
        targetId,
        clubMonthId: null,
        reason,
        comment: comment || '',
      });
    } catch (err) {
      // Уникальный индекс (reporterUserId + targetType + targetId):
      // на одного человека жалуемся один раз — повтор считаем успехом,
      // чтобы клиент не показывал ошибку.
      if (err && err.code === 11000) {
        return success(res, { reported: true, duplicate: true });
      }
      throw err;
    }

    return success(res, { reported: true, reportId: report._id });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
