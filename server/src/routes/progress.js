const { Router } = require('express');
const { z } = require('zod');
const mongoose = require('mongoose');
const { validate } = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');
const { success } = require('../utils/response');
const { AppError } = require('../middleware/error');
const Progress = require('../models/Progress');
const Book = require('../models/Book');
const Quote = require('../models/Quote');
const logger = require('../config/logger');
// «Дослушан» — общее правило для «Моего прогресса» и полки (G3), см. shelf.service.
const { isBookCompleted, autoShelf } = require('../services/shelf.service');
const streakService = require('../services/streak.service');

const router = Router();

// Все endpoints требуют авторизацию — прогресс привязан к юзеру.
router.use(requireAuth);

/**
 * GET /api/progress/stats
 * Сводная статистика прослушивания (экран «Мой прогресс», 4.45, задача 6.2).
 *
 * ⚠️ ВАЖНО: этот маршрут ОБЯЗАН стоять ВЫШЕ '/:bookId' — иначе Express примет
 * слово "stats" за bookId и вернёт ошибку невалидного ObjectId.
 *
 * Статистика — ЗА ВСЁ ВРЕМЯ (решение 12.07.2026). Недельной разбивки нет
 * осознанно: Progress хранит только суммарные секунды по книге, посуточной
 * истории прослушивания в базе не существует. Считать «минуты за неделю» из
 * этого нельзя — вместо честного нуля лучше показывать честную сумму.
 * Если недельная динамика понадобится — нужна отдельная посуточная запись
 * (новая коллекция или словарь в Progress), это отдельная задача.
 *
 * Ответ:
 * - totalMinutes — всего минут прослушано
 * - booksStarted — сколько разборов начато
 * - booksCompleted — сколько дослушано целиком (все части)
 * - quotesCount — сколько цитат в дневнике
 * - lastListenedAt — когда слушали в последний раз (null если ни разу)
 */
router.get('/stats', async (req, res, next) => {
  try {
    const userId = req.user.userId;

    const progresses = await Progress.find({ userId })
      .select('bookId listenedPartNumbers totalListenedSeconds lastListenedAt')
      .lean();

    // Считаем ТОЛЬКО по существующим опубликованным книгам. Осиротевший
    // прогресс (книга удалена / снята с публикации) в статистику не идёт —
    // иначе booksStarted расходится со списком «Мой прогресс» (/list), где
    // такие книги отфильтрованы (симптом «2 начато, а карточка одна»).
    const bookIds = progresses.map((p) => p.bookId);
    const books = await Book.find({ _id: { $in: bookIds }, isPublished: true })
      .select('parts isPartOfClub clubMonth')
      .lean();
    const partsByBook = new Map(
      books.map((b) => [String(b._id), (b.parts || []).length])
    );
    const bookById = new Map(books.map((b) => [String(b._id), b]));

    let totalSeconds = 0;
    let booksStarted = 0;
    let booksCompleted = 0;
    let lastListenedAt = null;
    for (const p of progresses) {
      if (!partsByBook.has(String(p.bookId))) continue; // осиротевшая/снятая
      booksStarted += 1;
      totalSeconds += p.totalListenedSeconds || 0;
      const listened = (p.listenedPartNumbers || []).length;
      if (isBookCompleted(bookById.get(String(p.bookId)), listened)) {
        booksCompleted += 1;
      }
      if (
        p.lastListenedAt &&
        (!lastListenedAt || p.lastListenedAt > lastListenedAt)
      ) {
        lastListenedAt = p.lastListenedAt;
      }
    }

    const quotesCount = await Quote.countDocuments({ userId });

    return success(res, {
      stats: {
        totalMinutes: Math.round(totalSeconds / 60),
        booksStarted,
        booksCompleted,
        quotesCount,
        lastListenedAt,
      },
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/progress/list
 * Список начатых и дослушанных разборов (экран «Мой прогресс», 4.45).
 *
 * ⚠️ ВАЖНО: этот маршрут ОБЯЗАН стоять ВЫШЕ '/:bookId' — иначе Express примет
 * слово "list" за bookId и вернёт ошибку невалидного ObjectId.
 *
 * Отдаёт все книги, которые юзер начал слушать, новые сверху (по lastListenedAt).
 * Для каждой — сама книга (та же проекция полей, что на главной), текущая часть
 * и позиция (чтобы тап продолжал с сохранённой секунды), сколько частей всего и
 * сколько прослушано, и флаг isCompleted (все части пройдены). Книги, снятые с
 * публикации, пропускаем — слушать их всё равно нельзя.
 *
 * Ответ: { items: [{ book, currentPartNumber, positionSeconds, totalParts,
 *                     listenedParts, isCompleted, lastListenedAt }] }
 */
router.get('/list', async (req, res, next) => {
  try {
    const userId = req.user.userId;

    const progresses = await Progress.find({ userId })
      .sort({ lastListenedAt: -1 })
      .select(
        'bookId currentPartNumber positionSeconds listenedPartNumbers lastListenedAt'
      )
      .lean();

    if (progresses.length === 0) {
      return success(res, { items: [] });
    }

    const bookFields =
      'title author coverImageUrl coverGradientColors coverLabel bookSlug ' +
      'durationTotal rating reviewCount priceUsd priceRub priceByn isFree isPartOfClub ' +
      'clubMonth categories parts';

    const bookIds = progresses.map((p) => p.bookId);
    const books = await Book.find({ _id: { $in: bookIds }, isPublished: true })
      .select(bookFields)
      .lean();
    const bookById = new Map(books.map((b) => [String(b._id), b]));

    const items = [];
    for (const p of progresses) {
      const book = bookById.get(String(p.bookId));
      if (!book) continue; // снята с публикации — пропускаем

      const totalParts = (book.parts || []).length;
      const listenedParts = (p.listenedPartNumbers || []).length;
      const isCompleted = isBookCompleted(book, listenedParts);

      items.push({
        book,
        currentPartNumber: p.currentPartNumber,
        positionSeconds: p.positionSeconds,
        totalParts,
        listenedParts,
        isCompleted,
        lastListenedAt: p.lastListenedAt,
      });
    }

    return success(res, { items });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/progress/:bookId
 * Получить прогресс юзера по конкретной книге.
 * Если прогресса нет — возвращает defaults (часть 1, позиция 0).
 */
router.get('/:bookId', async (req, res, next) => {
  try {
    const { bookId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(bookId)) {
      throw new AppError('BOOK_NOT_FOUND', 'Неверный bookId', 400);
    }

    const progress = await Progress.findOne({
      userId: req.user.userId,
      bookId,
    }).lean();

    if (!progress) {
      // Прогресса нет — возвращаем дефолт чтобы плеер начал с начала.
      return success(res, {
        progress: {
          bookId,
          currentPartNumber: 1,
          positionSeconds: 0,
          listenedPartNumbers: [],
          totalListenedSeconds: 0,
          lastListenedAt: null,
        },
      });
    }

    return success(res, { progress });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/progress
 * Сохранить/обновить прогресс. Шлётся плеером каждые 30 секунд + при pause/выходе.
 *
 * Body:
 * - bookId (string, required) — ObjectId книги
 * - currentPartNumber (int, required) — номер текущей части (1-based)
 * - positionSeconds (int, required) — позиция в секундах в текущей части
 * - markPartCompleted (bool, optional) — пометить currentPartNumber как прослушанную
 * - listenedSecondsSinceLast (number, optional; I2, 10.12.2026) — сколько
 *   секунд реально играл плеер с прошлого сохранения (с повторами и
 *   перемоткой назад). Сервер берёт не больше, чем реально прошло с прошлого
 *   сохранения прогресса участницы (по любой книге; первого сохранения нет —
 *   0), и прибавляет к сегодняшнему дню серии; ≥600 с за день → день засчитан.
 *
 * Полка (G3, 10.12.2026): первое сохранение по книге кладёт разбор в «Читаю»,
 * последняя прослушанная часть (isBookCompleted) — в «Прочитала».
 *
 * Ответ: { progress, streak? } — streak только если прислан
 * listenedSecondsSinceLast: { todayCounted, newlyCounted, current }.
 */
const updateSchema = z.object({
  bookId: z.string().refine((s) => mongoose.Types.ObjectId.isValid(s), {
    message: 'bookId должен быть валидным ObjectId',
  }),
  currentPartNumber: z.number().int().min(1),
  positionSeconds: z.number().int().min(0),
  markPartCompleted: z.boolean().optional(),
  listenedSecondsSinceLast: z.number().min(0).max(86400).optional(),
});

router.post('/', validate(updateSchema), async (req, res, next) => {
  try {
    const {
      bookId,
      currentPartNumber,
      positionSeconds,
      markPartCompleted,
      listenedSecondsSinceLast,
    } = req.body;
    const userId = req.user.userId;
    const now = new Date();

    // Проверяем что книга существует и часть валидна.
    const book = await Book.findById(bookId).select('parts isPartOfClub clubMonth').lean();
    if (!book) {
      throw new AppError('BOOK_NOT_FOUND', 'Книга не найдена', 404);
    }
    const partExists = book.parts.some((p) => p.number === currentPartNumber);
    if (!partExists) {
      throw new AppError('NOT_FOUND', 'Часть не найдена', 404);
    }

    // I2: время прошлого сохранения по ЛЮБОЙ книге — потолок для
    // listenedSecondsSinceLast. Старые клиенты поле не шлют — запроса нет.
    let listenSeconds = 0;
    if (listenedSecondsSinceLast > 0) {
      const last = await Progress.findOne({ userId })
        .sort({ lastListenedAt: -1 })
        .select('lastListenedAt')
        .lean();
      listenSeconds = streakService.cappedListenSeconds(
        listenedSecondsSinceLast,
        last && last.lastListenedAt,
        now
      );
    }

    // Получаем существующий прогресс (или null).
    const existing = await Progress.findOne({
      userId,
      bookId,
    });

    // «Всего прослушано» считаем по МАКСИМУМУ дошедшей позиции в каждой части,
    // а не по приросту от последней сохранённой секунды. Иначе переслушивание
    // уже пройденного накручивало бы минуты (сервер добавлял их повторно).
    const partKey = String(currentPartNumber);
    const savedMax =
      existing && existing.maxPositionByPart
        ? existing.maxPositionByPart.get(partKey)
        : undefined;

    let prevMax;
    if (savedMax !== undefined && savedMax !== null) {
      prevMax = savedMax;
    } else if (existing && existing.currentPartNumber === currentPartNumber) {
      // Старые записи без карты: берём последнюю сохранённую позицию той
      // же части как стартовый максимум — чтобы при первом сохранении после
      // обновления ничего не задвоить.
      prevMax = existing.positionSeconds || 0;
    } else {
      prevMax = 0;
    }

    // Считаем только НОВУЮ пройденную «землю».
    let secondsDelta = 0;
    if (positionSeconds > prevMax) {
      secondsDelta = positionSeconds - prevMax;
    }
    const newMax = prevMax > positionSeconds ? prevMax : positionSeconds;

    // Прослушанные части (для галочек).
    const listenedSet = new Set(existing ? existing.listenedPartNumbers : []);
    if (markPartCompleted === true) {
      listenedSet.add(currentPartNumber);
    }

    const updated = await Progress.findOneAndUpdate(
      { userId, bookId },
      {
        $set: {
          currentPartNumber,
          positionSeconds,
          listenedPartNumbers: Array.from(listenedSet).sort((a, b) => a - b),
          lastListenedAt: now,
          [`maxPositionByPart.${partKey}`]: newMax,
        },
        $inc: { totalListenedSeconds: secondsDelta },
      },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    ).lean();

    // G3: полка. Первое сохранение по книге → «Читаю»; дослушала → «Прочитала».
    // Переложенные/убранные участницей не трогаются (shelf.service.autoShelf).
    const listenedCount = (updated.listenedPartNumbers || []).length;
    if (markPartCompleted === true && isBookCompleted(book, listenedCount, now)) {
      await autoShelf(userId, bookId, 'read');
    } else if (!existing) {
      await autoShelf(userId, bookId, 'reading');
    }

    // I2: прослушивание в серию. Ошибка серии не должна ронять сохранение прогресса.
    let streak;
    if (listenedSecondsSinceLast !== undefined) {
      try {
        const r = await streakService.addListening(userId, listenSeconds, now);
        if (r) {
          streak = {
            todayCounted: r.todayCounted,
            newlyCounted: r.newlyCounted,
            current: r.streakCurrent,
          };
        }
      } catch (err) {
        logger.warn('Серия: прослушивание не учтено', { userId: String(userId), message: err.message });
      }
    }

    return success(res, streak ? { progress: updated, streak } : { progress: updated });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
