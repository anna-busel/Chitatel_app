const mongoose = require('mongoose');

/**
 * Клуб месяца — главная сущность Фазы 4.
 *
 * Один месяц = одна книга. Каждое 1-е число стартует новый клуб,
 * предыдущий уходит в архив. Доступ к архивному клубу — 31 день
 * после endsAt для пользователей чья подписка истекла (см. MASTER 4.37).
 *
 * Связь с Book:
 * - bookId — ссылка на конкретный аудиоразбор (4 части)
 * - Book.isPartOfClub=true и Book.clubMonth='YYYY-MM' дают обратную связь
 *
 * Расписание открытия частей:
 * - partSchedule — массив дат открытия для каждой части (1..N)
 * - При запросе клуба фронтенд сравнивает с текущей датой и решает
 *   доступна часть или показывать «Откроется DD числа»
 *
 * Закреплённые сообщения (только Анна; с 18.12.2026 несколько — CH1):
 * - pinnedMessageIds — все закрепы, pinnedMessageId — последний (для старых версий)
 *
 * Параллельные клубы:
 * - Активный клуб определяется по isActive=true (выставляется cron-задачей
 *   ежедневно в 00:00) или фильтром startsAt <= now < endsAt
 * - В момент перехода с месяца на месяц предыдущий имеет archiveUntilDate
 *   в будущем — это используется в middleware requireSubscription для решения
 *   допускать ли истёкшую подписку к старому клубу
 */
const partScheduleSchema = new mongoose.Schema(
  {
    partNumber: { type: Number, required: true },
    opensAt: { type: Date, required: true },
  },
  { _id: false }
);

// Живая встреча с Анной в Zoom для Тарифа 2 (UPDATES-PLAN M, 28.10.2026).
// ⚠️ zoomUrl — платный доступ: resolveClubAccess вырезает встречи из клуба,
// и в ответах GET /api/club/current и /:id они приходят отдельным полем
// meetings — только участницам с Тарифом 2 этого месяца (иначе null).
const meetingSchema = new mongoose.Schema({
  title: { type: String, default: 'Встреча с Анной', maxlength: 200 },
  startsAt: { type: Date, required: true },
  zoomUrl: { type: String, required: true, maxlength: 500 },
  // Пуш «через час начало» уже ушёл — чтобы планировщик не слал второй раз.
  reminderSentAt: { type: Date, default: null },
});

// Подкасты Анны (UPDATES-PLAN PD, 30.11.2026): отдельные выпуски внутри
// клуба, НЕ части разбора — прогресс разбора их не касается. Файл всегда mp3
// (ogg/m4a/wav админка конвертирует ffmpeg при загрузке), лежит в
// <AUDIO_BASE_PATH>/club-podcasts/<YYYY-MM>/<id>.mp3, отдаётся через signed URL
// (GET /api/club/:id/podcasts/:podcastId/audio). audioFilename наружу не
// отдаём: resolveClubAccess кладёт в req.club только id, название, длительность
// и дату (serializePodcasts).
const podcastSchema = new mongoose.Schema({
  title: { type: String, required: true, maxlength: 200 },
  audioFilename: { type: String, required: true },
  duration: { type: Number, default: 0 }, // секунды
  // Момент, с которого подкаст виден участницам. В будущем — запланирован
  // (UPDATES-PLAN PS, 16.12.2026): до этого времени его нет в клубе.
  publishedAt: { type: Date, default: Date.now },
  // Пуш о запланированном подкасте ждёт момента публикации; pushSentAt —
  // когда планировщик его отправил (jobs/podcast-publish.js).
  pushPending: { type: Boolean, default: false },
  pushSentAt: { type: Date, default: null },
});

const clubMonthSchema = new mongoose.Schema(
  {
    // Идентификация месяца
    month: { type: Number, required: true, min: 1, max: 12 },
    year: { type: Number, required: true },

    // Книга разбора
    bookId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Book',
      required: true,
    },

    // Дублирование данных из Book для скорости (denormalization).
    // Заполняется при создании клуба, обновляется если книга меняется.
    title: { type: String, required: true }, // 'Бегство от свободы'
    author: { type: String, default: '' },

    // Расписание клуба
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    archiveUntilDate: { type: Date, required: true }, // endsAt + 31 день

    // Расписание открытия частей (если пусто — все части доступны со старта)
    partSchedule: { type: [partScheduleSchema], default: [] },

    // Состояние
    isActive: { type: Boolean, default: false, index: true },

    // Статистика (обновляется триггерами в сервисах)
    participantCount: { type: Number, default: 0 },
    messageCount: { type: Number, default: 0 },

    // Последнее закреплённое сообщение (закрепляет только Анна). Читают
    // версии приложения до 1.0.8; всегда = последний элемент pinnedMessageIds.
    pinnedMessageId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ChatMessage',
      default: null,
    },

    // CH1 (18.12.2026): все закреплённые, от старых к новым, до 20
    // (services/club-pins.service.js).
    pinnedMessageIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'ChatMessage' }],
      default: [],
    },

    // Встречи Тарифа 2 этого месяца (см. meetingSchema выше).
    meetings: { type: [meetingSchema], default: [] },

    // Подкасты Анны этого клуба (см. podcastSchema выше).
    podcasts: { type: [podcastSchema], default: [] },

    // Пуши чата клуба (решение Анны 07.11.2026, services/club-chat-push):
    // lastAnnaPushAt — антиспам пуша «Анна написала» (с 15.11.2026 пуш о
    // каждом сообщении, поле больше не пишется); lastDigestAt — когда ушла
    // вечерняя сводка, чтобы рестарт в 21:00 её не задвоил.
    lastAnnaPushAt: { type: Date, default: null },
    lastDigestAt: { type: Date, default: null },
    // Дайджест новых вопросов Анне (UPDATES-PLAN D6, 15.11.2026) — когда ушёл
    // последний, чтобы рестарт в момент cron его не задвоил.
    lastQaDigestAt: { type: Date, default: null },
  },
  {
    timestamps: true,
  }
);

// Уникальная пара (month, year) — один клуб на один месяц.
clubMonthSchema.index({ year: 1, month: 1 }, { unique: true });

// Быстрый поиск активного клуба.
clubMonthSchema.index({ isActive: 1, startsAt: -1 });

// Для определения архивного доступа в middleware (4.2).
clubMonthSchema.index({ endsAt: 1, archiveUntilDate: 1 });

module.exports = mongoose.model('ClubMonth', clubMonthSchema);
