const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const { promisify } = require('util');
const multer = require('multer');
const { Router } = require('express');
const { z } = require('zod');
const mongoose = require('mongoose');
const { validate } = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');
const { requireAdmin, archiveWindowEnd } = require('../middleware/subscription');
const { success } = require('../utils/response');
const { AppError } = require('../middleware/error');
const Book = require('../models/Book');
const ClubMonth = require('../models/ClubMonth');
const logger = require('../config/logger');
const { materialsForClubMonth } = require('../crm/services/access.service');
const config = require('../config');
const { notifyPodcast, isPodcastPublished } = require('../services/club-podcast.service');

const execFileAsync = promisify(execFile);

const router = Router();

// Управление клубом месяца — только админ.
router.use(requireAuth, requireAdmin);

/* ------------------------------------------------------------------ *
 *                          ХЕЛПЕРЫ                                   *
 * ------------------------------------------------------------------ */

// 'YYYY-MM' (padded) — формат Book.clubMonth (см. модель Book, '2026-03').
function clubMonthKey(year, month) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

// Активность клуба ОПРЕДЕЛЯЕТСЯ ДАТАМИ, а не флагом: приложение (routes/club.js)
// ищет текущий клуб по startsAt <= now <= endsAt. Поле isActive — вторичное,
// держим его в синхроне с датами, чтобы админка/статистика не врали.
function computeIsActive(startsAt, endsAt) {
  const now = Date.now();
  return startsAt.getTime() <= now && now <= endsAt.getTime();
}

// Клуб занимает ПОЛНЫЙ календарный месяц (один месяц — один разбор). Нормализуем
// даты к границам месяца по (year, month), какие бы конкретные дни ни ввели в
// админке. Это убирает пересечение на стыке месяцев (когда «Конец» одного и
// «Начало» другого стоят на одну дату) и делает архивное окно верным: месяц
// клуба + следующий месяц. UTC — детерминированно (VPS в UTC) и согласуется с
// выводом month/year из startsAt ниже. day 0 следующего месяца = последний день
// текущего.
function monthBounds(year, month) {
  return {
    startsAt: new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0)),
    endsAt: new Date(Date.UTC(year, month, 0, 23, 59, 59, 999)),
  };
}

function serializeClub(club, book) {
  // isActive считаем ВЖИВУЮ по датам (та же логика, что в приложении и в
  // проверке доступа: startsAt <= now <= endsAt). Хранимое club.isActive
  // устаревает — клуб, который закончился, продолжал бы показываться
  // «активным». Здесь же отдаём актуальное состояние.
  const now = Date.now();
  const startMs = new Date(club.startsAt).getTime();
  const endMs = new Date(club.endsAt).getTime();
  const archiveMs = club.archiveUntilDate
    ? new Date(club.archiveUntilDate).getTime()
    : endMs;
  const isActive = startMs <= now && now <= endMs;
  // В архивном окне: клуб уже закончился, но ещё доступен истёкшим подпискам.
  const isArchive = now > endMs && now <= archiveMs;
  return {
    id: String(club._id),
    month: club.month,
    year: club.year,
    bookId: String(club.bookId),
    bookTitle: book ? book.title : club.title,
    bookSlug: book ? book.bookSlug : '',
    title: club.title,
    author: club.author,
    startsAt: club.startsAt,
    endsAt: club.endsAt,
    archiveUntilDate: club.archiveUntilDate,
    isActive,
    isArchive,
    participantCount: club.participantCount,
    messageCount: club.messageCount,
    partSchedule: (club.partSchedule || []).map((p) => ({
      partNumber: p.partNumber,
      opensAt: p.opensAt,
    })),
    // Встречи Тарифа 2 (UPDATES-PLAN M) — админке со ссылками.
    meetings: (club.meetings || []).map((m) => ({
      id: String(m._id),
      title: m.title,
      startsAt: m.startsAt,
      zoomUrl: m.zoomUrl,
      reminderSentAt: m.reminderSentAt || null,
    })),
    // Подкасты Анны (UPDATES-PLAN PD) — новые сверху; запланированные
    // (PS) помечены scheduled, pushPending — пуш уйдёт в момент публикации.
    podcasts: (club.podcasts || [])
      .map((p) => ({
        id: String(p._id),
        title: p.title,
        duration: p.duration || 0,
        publishedAt: p.publishedAt,
        scheduled: !isPodcastPublished(p),
        pushPending: Boolean(p.pushPending),
      }))
      .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt)),
  };
}

/**
 * Проставить/снять обратную связь на книге (Book.isPartOfClub / clubMonth).
 * Книга-разбор клуба исключается из списков «популярное/бесплатное» именно
 * по isPartOfClub (см. books.js, home.js).
 */
async function markBookInClub(bookId, year, month) {
  await Book.updateOne(
    { _id: bookId },
    { $set: { isPartOfClub: true, clubMonth: clubMonthKey(year, month) } }
  );
}

// Отвязка разбора от клуба (смена книги / удаление клуба). Снимаем только
// clubMonth: флаг isPartOfClub ОСТАЁТСЯ — клубный разбор эксклюзивен навсегда.
// Раньше флаг сбрасывался, и опубликованный разбор после удаления клуба
// всплывал в общем каталоге (books.js фильтрует по isPartOfClub), а заново
// привязать его к клубу было уже нельзя (см. assertClubBook).
async function unmarkBookIfUnused(bookId, exceptClubId) {
  const stillUsed = await ClubMonth.exists({
    bookId,
    _id: { $ne: exceptClubId },
  });
  if (!stillUsed) {
    await Book.updateOne({ _id: bookId }, { $set: { clubMonth: null } });
  }
}

// К клубу привязывается ТОЛЬКО разбор, созданный для клуба (кнопка «Создать
// разбор для клуба» → isPartOfClub с рождения). Обычный каталожный разбор
// сюда не пускаем: markBookInClub поставил бы ему isPartOfClub и он молча
// исчез бы из каталога, «Популярного» и главной для всех покупательниц.
function assertClubBook(book) {
  if (!book.isPartOfClub) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Этот разбор из общего каталога. Для клуба выберите разбор, созданный кнопкой «Создать разбор для клуба»',
      400
    );
  }
}

/* ------------------------------------------------------------------ *
 *                          СПИСОК КЛУБОВ                             *
 * ------------------------------------------------------------------ */
// GET /api/admin/club — все клубы (новые сверху).
router.get('/', async (_req, res, next) => {
  try {
    const clubs = await ClubMonth.find().sort({ startsAt: -1 }).lean();
    const bookIds = clubs.map((c) => c.bookId);
    const books = await Book.find({ _id: { $in: bookIds } })
      .select('title bookSlug')
      .lean();
    const bookById = new Map(books.map((b) => [String(b._id), b]));

    const items = clubs.map((c) =>
      serializeClub(c, bookById.get(String(c.bookId)))
    );
    return success(res, { items, total: items.length });
  } catch (err) {
    return next(err);
  }
});

/* ------------------------------------------------------------------ *
 *                           ОДИН КЛУБ                                *
 * ------------------------------------------------------------------ */
router.get('/:id', async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      throw new AppError('NOT_FOUND', 'Клуб не найден', 404);
    }
    const club = await ClubMonth.findById(req.params.id).lean();
    if (!club) {
      throw new AppError('NOT_FOUND', 'Клуб не найден', 404);
    }
    const book = await Book.findById(club.bookId)
      .select('title bookSlug')
      .lean();
    return success(res, { club: serializeClub(club, book) });
  } catch (err) {
    return next(err);
  }
});

/* ------------------------------------------------------------------ *
 *                         СОЗДАНИЕ КЛУБА                             *
 * ------------------------------------------------------------------ */
const partScheduleItemSchema = z.object({
  partNumber: z.coerce.number().int().min(1).max(50),
  opensAt: z.coerce.date(),
});

const clubSchema = z.object({
  bookId: z.string().refine((s) => mongoose.Types.ObjectId.isValid(s), {
    message: 'bookId должен быть валидным ObjectId',
  }),
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  year: z.coerce.number().int().min(2024).max(2100).optional(),
  partSchedule: z.array(partScheduleItemSchema).max(50).default([]),
});

router.post('/', validate(clubSchema), async (req, res, next) => {
  try {
    const data = req.body;
    if (data.endsAt <= data.startsAt) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Дата окончания должна быть позже даты начала',
        400
      );
    }

    const book = await Book.findById(data.bookId);
    if (!book) {
      throw new AppError('NOT_FOUND', 'Разбор для клуба не найден', 404);
    }
    assertClubBook(book);

    // month/year: из payload или выводим из startsAt (UTC — детерминированно).
    const year = data.year || data.startsAt.getUTCFullYear();
    const month = data.month || data.startsAt.getUTCMonth() + 1;

    const dup = await ClubMonth.findOne({ year, month });
    if (dup) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Клуб на ${clubMonthKey(year, month)} уже существует`,
        400
      );
    }

    // Нормализуем к полному календарному месяцу (см. monthBounds).
    const { startsAt, endsAt } = monthBounds(year, month);

    const club = await ClubMonth.create({
      month,
      year,
      bookId: book._id,
      title: book.title,
      author: book.author,
      startsAt,
      endsAt,
      archiveUntilDate: archiveWindowEnd(endsAt),
      partSchedule: data.partSchedule,
      isActive: computeIsActive(startsAt, endsAt),
      participantCount: 0,
      messageCount: 0,
    });

    await markBookInClub(book._id, year, month);

    // Тариф 3 (CRM-PLAN B3, 05.11.2026): у кого в CRM оплачен этот месяц с
    // «материалы навсегда» — разбор клуба в purchasedBooks. В фоне: создание
    // клуба от CRM не зависит, ошибка — только в лог.
    materialsForClubMonth(club).catch((err) =>
      logger.error('CRM materialsForClubMonth error', {
        clubMonthId: String(club._id),
        message: err.message,
      })
    );

    return success(res, { club: serializeClub(club, book) }, 201);
  } catch (err) {
    return next(err);
  }
});

/* ------------------------------------------------------------------ *
 *                       РЕДАКТИРОВАНИЕ КЛУБА                         *
 * ------------------------------------------------------------------ */
router.patch('/:id', validate(clubSchema), async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      throw new AppError('NOT_FOUND', 'Клуб не найден', 404);
    }
    const club = await ClubMonth.findById(req.params.id);
    if (!club) {
      throw new AppError('NOT_FOUND', 'Клуб не найден', 404);
    }

    const data = req.body;
    if (data.endsAt <= data.startsAt) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Дата окончания должна быть позже даты начала',
        400
      );
    }

    const book = await Book.findById(data.bookId);
    if (!book) {
      throw new AppError('NOT_FOUND', 'Разбор для клуба не найден', 404);
    }
    assertClubBook(book);

    const year = data.year || data.startsAt.getUTCFullYear();
    const month = data.month || data.startsAt.getUTCMonth() + 1;

    // Проверка уникальности (year, month), исключая сам этот клуб.
    const dup = await ClubMonth.findOne({
      year,
      month,
      _id: { $ne: club._id },
    });
    if (dup) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Клуб на ${clubMonthKey(year, month)} уже существует`,
        400
      );
    }

    const prevBookId = String(club.bookId);

    // Нормализуем к полному календарному месяцу (см. monthBounds).
    const { startsAt, endsAt } = monthBounds(year, month);

    club.month = month;
    club.year = year;
    club.bookId = book._id;
    club.title = book.title;
    club.author = book.author;
    club.startsAt = startsAt;
    club.endsAt = endsAt;
    club.archiveUntilDate = archiveWindowEnd(endsAt);
    club.partSchedule = data.partSchedule;
    club.isActive = computeIsActive(startsAt, endsAt);
    await club.save();

    // Если книгу клуба сменили — снять флаг со старой (если она больше нигде
    // не используется) и проставить новой.
    if (prevBookId !== String(book._id)) {
      await unmarkBookIfUnused(prevBookId, club._id);
    }
    await markBookInClub(book._id, year, month);

    return success(res, { club: serializeClub(club, book) });
  } catch (err) {
    return next(err);
  }
});

/* ------------------------------------------------------------------ *
 *             ВСТРЕЧИ ТАРИФА 2 (UPDATES-PLAN M, 28.10.2026)            *
 * ------------------------------------------------------------------ */
const meetingItemSchema = z.object({
  id: z.string().optional(),
  title: z.string().trim().max(200).optional().default('Встреча с Анной'),
  startsAt: z.coerce.date(),
  zoomUrl: z
    .string()
    .trim()
    .max(500)
    .refine((u) => /^https:\/\/\S+$/i.test(u), {
      message: 'Ссылка должна начинаться с https://',
    }),
});
const meetingsSchema = z.object({
  meetings: z.array(meetingItemSchema).max(20),
});

/**
 * PUT /api/admin/club/:id/meetings  { meetings: [{ id?, title, startsAt, zoomUrl }] }
 * Заменяет список встреч клуба целиком (админка шлёт всё, что на экране).
 * У встречи, которая была и время не поменялось, сохраняем отметку
 * «напоминание отправлено» — чтобы пуш не ушёл второй раз. Поменяли время —
 * напоминание уйдёт заново к новому времени.
 */
router.put('/:id/meetings', validate(meetingsSchema), async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      throw new AppError('NOT_FOUND', 'Клуб не найден', 404);
    }
    const club = await ClubMonth.findById(req.params.id);
    if (!club) {
      throw new AppError('NOT_FOUND', 'Клуб не найден', 404);
    }
    const prevById = new Map(
      (club.meetings || []).map((m) => [String(m._id), m])
    );
    club.meetings = req.body.meetings.map((m) => {
      const prev = m.id ? prevById.get(m.id) : null;
      const sameTime =
        prev && new Date(prev.startsAt).getTime() === m.startsAt.getTime();
      return {
        ...(prev ? { _id: prev._id } : {}),
        title: m.title || 'Встреча с Анной',
        startsAt: m.startsAt,
        zoomUrl: m.zoomUrl,
        reminderSentAt: sameTime ? prev.reminderSentAt : null,
      };
    });
    await club.save();
    const book = await Book.findById(club.bookId).select('title bookSlug').lean();
    return success(res, { club: serializeClub(club, book) });
  } catch (err) {
    return next(err);
  }
});

/* ------------------------------------------------------------------ *
 *                        ПОДКАСТЫ АННЫ                               *
 * ------------------------------------------------------------------ *
 * UPDATES-PLAN PD (30.11.2026). Отдельные выпуски в клубе, не части
 * разбора. Принимаем mp3 как есть; ogg/opus (голосовые и запись из
 * Telegram), m4a, aac, wav, webm — конвертируем ffmpeg в mp3 128k, чтобы
 * плеер на iOS и Android играл один формат (iOS не играет ogg).
 * Файл: <AUDIO_BASE_PATH>/club-podcasts/<YYYY-MM>/<podcastId>.mp3.
 * notify=true — пуш «Новый подкаст Анны» всем, кто видит клуб
 * (findClubReaders, настройка «Новые аудио»). */
const PODCAST_MAX_BYTES = 500 * 1024 * 1024;
const PODCAST_EXT = new Set(['mp3', 'ogg', 'oga', 'opus', 'm4a', 'mp4', 'aac', 'wav', 'webm']);
const PODCAST_MIME = new Set([
  'audio/mpeg', 'audio/mp3', 'audio/ogg', 'application/ogg', 'audio/opus',
  'video/ogg', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/wav',
  'audio/x-wav', 'audio/wave', 'audio/webm', 'video/webm',
]);
const PODCAST_TMP_DIR = path.join(os.tmpdir(), 'chitatel-upload');
const uploadPodcast = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdir(PODCAST_TMP_DIR, { recursive: true }, (err) =>
        cb(err, PODCAST_TMP_DIR)
      );
    },
  }),
  limits: { fileSize: PODCAST_MAX_BYTES },
});

function podcastExt(file) {
  const ext = path.extname(file.originalname || '').slice(1).toLowerCase();
  return ext;
}

function isAllowedPodcast(file) {
  const ext = podcastExt(file);
  return PODCAST_EXT.has(ext) || PODCAST_MIME.has(file.mimetype);
}

function isMp3(file) {
  const ext = podcastExt(file);
  if (ext) {return ext === 'mp3';}
  return file.mimetype === 'audio/mpeg' || file.mimetype === 'audio/mp3';
}

async function probeSeconds(fullPath) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=nw=1:nk=1',
      fullPath,
    ]);
    const seconds = parseFloat(String(stdout).trim());
    return Number.isFinite(seconds) ? Math.round(seconds) : 0;
  } catch (_err) {
    return 0;
  }
}

// Запланировать можно не дальше чем на 120 дней вперёд.
const PUBLISH_AHEAD_MS = 120 * 24 * 60 * 60 * 1000;

/**
 * Время публикации из админки (ISO с поясом, админка шлёт московское).
 * Пусто — сейчас. Прошлое — тоже сейчас. Неверное или слишком далёкое — 400.
 */
function parsePublishAt(value, now = new Date()) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (!s) {return now;}
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) {
    throw new AppError('VALIDATION_ERROR', 'Неверная дата публикации', 400);
  }
  if (d.getTime() - now.getTime() > PUBLISH_AHEAD_MS) {
    throw new AppError('VALIDATION_ERROR', 'Запланировать можно не дальше чем на 120 дней', 400);
  }
  return d.getTime() < now.getTime() ? now : d;
}

const podcastMetaSchema = z.object({
  title: z.string().trim().min(1, 'Укажите название подкаста').max(200),
  notify: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v === true || v === 'true'),
  // Когда опубликовать (UPDATES-PLAN PS): ISO, пусто — сразу.
  publishAt: z.string().trim().max(40).optional(),
});

router.post(
  '/:id/podcasts',
  uploadPodcast.single('audio'),
  validate(podcastMetaSchema),
  async (req, res, next) => {
    let outPath = null;
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        throw new AppError('NOT_FOUND', 'Клуб не найден', 404);
      }
      const club = await ClubMonth.findById(req.params.id);
      if (!club) {
        throw new AppError('NOT_FOUND', 'Клуб не найден', 404);
      }
      if (!req.file) {
        throw new AppError('VALIDATION_ERROR', 'Аудиофайл не получен', 400);
      }
      if (!isAllowedPodcast(req.file)) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Недопустимый формат аудио (mp3, ogg, m4a, aac, wav)',
          400
        );
      }

      const now = new Date();
      const publishedAt = parsePublishAt(req.body.publishAt, now);
      const scheduled = publishedAt.getTime() > now.getTime();

      const podcastId = new mongoose.Types.ObjectId();
      const relPath = path.posix.join(
        'club-podcasts',
        clubMonthKey(club.year, club.month),
        `${podcastId}.mp3`
      );
      outPath = path.join(config.audio.basePath, relPath);
      await fs.promises.mkdir(path.dirname(outPath), { recursive: true });
      const tmpOut = `${outPath}.tmp.mp3`;

      if (isMp3(req.file)) {
        try {
          await fs.promises.rename(req.file.path, tmpOut);
        } catch (_e) {
          await fs.promises.copyFile(req.file.path, tmpOut);
        }
      } else {
        try {
          await execFileAsync(
            'ffmpeg',
            ['-y', '-i', req.file.path, '-vn', '-c:a', 'libmp3lame', '-b:a', '128k', tmpOut],
            { maxBuffer: 10 * 1024 * 1024 }
          );
        } catch (_e) {
          fs.promises.unlink(tmpOut).catch(() => {});
          throw new AppError(
            'VALIDATION_ERROR',
            'Не получилось перевести файл в mp3. Проверьте, что это аудио, или загрузите mp3',
            400
          );
        }
      }
      await fs.promises.rename(tmpOut, outPath);

      const duration = await probeSeconds(outPath);
      club.podcasts.push({
        _id: podcastId,
        title: req.body.title,
        audioFilename: relPath,
        duration,
        publishedAt,
        // Запланирован с пушем — пуш уйдёт в момент публикации (cron).
        pushPending: Boolean(req.body.notify && scheduled),
      });
      await club.save();
      outPath = null; // файл привязан к клубу — не удалять в finally

      if (req.body.notify && !scheduled) {
        const podcast = club.podcasts.find((p) => String(p._id) === String(podcastId));
        notifyPodcast(club.toObject(), podcast);
      }

      const book = await Book.findById(club.bookId).select('title bookSlug').lean();
      return success(res, { club: serializeClub(club, book) });
    } catch (err) {
      if (outPath) {fs.promises.unlink(outPath).catch(() => {});}
      return next(err);
    } finally {
      if (req.file && req.file.path) {
        fs.promises.unlink(req.file.path).catch(() => {});
      }
    }
  },
  // Ошибка multer/validate — подчищаем временный файл.
  (err, req, _res, next) => {
    if (req.file && req.file.path) {
      fs.promises.unlink(req.file.path).catch(() => {});
    }
    if (err instanceof multer.MulterError) {
      return next(new AppError('VALIDATION_ERROR', 'Аудиофайл слишком большой', 400));
    }
    return next(err);
  }
);

// Правка подкаста: название и/или время публикации (только пока он не вышел).
// publishNow — опубликовать запланированный сразу (пуш, если был отмечен).
const podcastTitleSchema = z
  .object({
    title: z.string().trim().min(1, 'Укажите название подкаста').max(200).optional(),
    publishAt: z.string().trim().min(1).max(40).optional(),
    publishNow: z.boolean().optional(),
  })
  .refine((b) => b.title !== undefined || b.publishAt !== undefined || b.publishNow, {
    message: 'Нечего менять',
  });

router.patch(
  '/:id/podcasts/:podcastId',
  validate(podcastTitleSchema),
  async (req, res, next) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        throw new AppError('NOT_FOUND', 'Клуб не найден', 404);
      }
      const club = await ClubMonth.findById(req.params.id);
      if (!club) {
        throw new AppError('NOT_FOUND', 'Клуб не найден', 404);
      }
      const podcast = (club.podcasts || []).find(
        (p) => String(p._id) === req.params.podcastId
      );
      if (!podcast) {
        throw new AppError('NOT_FOUND', 'Подкаст не найден', 404);
      }
      if (req.body.title !== undefined) {podcast.title = req.body.title;}
      const now = new Date();
      let sendNow = false;
      if (req.body.publishAt !== undefined || req.body.publishNow) {
        if (isPodcastPublished(podcast, now)) {
          throw new AppError('VALIDATION_ERROR', 'Подкаст уже опубликован, время не меняется', 400);
        }
        podcast.publishedAt = req.body.publishNow ? now : parsePublishAt(req.body.publishAt, now);
        // Перенесли на «сейчас» — пуш отправляем сразу, а не ждём cron.
        if (podcast.pushPending && podcast.publishedAt.getTime() <= now.getTime()) {
          podcast.pushPending = false;
          podcast.pushSentAt = now;
          sendNow = true;
        }
      }
      await club.save();
      if (sendNow) {notifyPodcast(club.toObject(), podcast);}
      const book = await Book.findById(club.bookId).select('title bookSlug').lean();
      return success(res, { club: serializeClub(club, book) });
    } catch (err) {
      return next(err);
    }
  }
);

router.delete('/:id/podcasts/:podcastId', async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      throw new AppError('NOT_FOUND', 'Клуб не найден', 404);
    }
    const club = await ClubMonth.findById(req.params.id);
    if (!club) {
      throw new AppError('NOT_FOUND', 'Клуб не найден', 404);
    }
    const podcast = (club.podcasts || []).find(
      (p) => String(p._id) === req.params.podcastId
    );
    if (!podcast) {
      throw new AppError('NOT_FOUND', 'Подкаст не найден', 404);
    }
    const file = podcast.audioFilename;
    club.podcasts = club.podcasts.filter(
      (p) => String(p._id) !== req.params.podcastId
    );
    await club.save();
    if (file) {
      fs.promises
        .unlink(path.join(config.audio.basePath, file))
        .catch(() => {});
    }
    const book = await Book.findById(club.bookId).select('title bookSlug').lean();
    return success(res, { club: serializeClub(club, book) });
  } catch (err) {
    return next(err);
  }
});

/* ------------------------------------------------------------------ *
 *                          УДАЛЕНИЕ КЛУБА                           *
 * ------------------------------------------------------------------ */
router.delete('/:id', async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      throw new AppError('NOT_FOUND', 'Клуб не найден', 404);
    }
    const club = await ClubMonth.findById(req.params.id);
    if (!club) {
      throw new AppError('NOT_FOUND', 'Клуб не найден', 404);
    }

    const bookId = String(club.bookId);
    const podcastFiles = (club.podcasts || [])
      .map((p) => p.audioFilename)
      .filter(Boolean);
    await club.deleteOne();
    // Файлы подкастов удалённого клуба (UPDATES-PLAN PD).
    podcastFiles.forEach((f) => {
      fs.promises.unlink(path.join(config.audio.basePath, f)).catch(() => {});
    });
    await unmarkBookIfUnused(bookId, club._id);

    return success(res, { deleted: true, id: String(club._id) });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
