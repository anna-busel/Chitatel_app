const fs = require('fs');
const logger = require('../config/logger');
const User = require('../models/User');
const DailyActivity = require('../models/DailyActivity');
const pushService = require('./push.service');
const imageService = require('./image.service');

/**
 * Серия (streak) — UPDATES-PLAN I1–I5, 10.12.2026.
 *
 * День засчитывается одной функцией markDay(userId, reason):
 * - 'photo'  — фото книги за день (I7, recordPhoto; одно фото в день);
 * - 'read'   — «Сегодня читала», страницы по желанию (I3, recordRead);
 * - 'post'   — фото в ленте (H7, подключится с лентой R4.5).
 * 13.12 (Анна, I7): прослушивание день больше НЕ засчитывает, чтобы в серии
 * могли участвовать все, и без подписки. Минуты прослушивания (I2,
 * addListening) копятся и показываются на экране серии.
 *
 * Сутки — по часовому поясу участницы (User.timezone, нет → Europe/Moscow).
 * В User хранится итог: streakCurrent (засчитанных дней подряд), streakBest,
 * streakFreezes (0..2), streakLastDate — последний ЗАКРЫТЫЙ день (засчитан или
 * закрыт заморозкой). Пропуск = дни строго между streakLastDate и сегодня.
 *
 * Заморозка (I4, решение Анны 26.10): каждые 7 засчитанных дней подряд +1,
 * копится максимум 2. Пропущенные дни закрываются заморозками (по одной на
 * день), если их хватает на ВСЕ пропущенные дни; не хватает — серия
 * сбрасывается в 0, заморозки остаются. Закрытый заморозкой день не прибавляет
 * к серии, но и не рвёт её (как в Duolingo).
 *
 * Пересчёт пропусков (settle) делается ежечасно из push-scheduler (у каждой
 * участницы — сразу после её полуночи) и ещё «лениво» перед каждым засчётом и
 * при GET /api/streak — на случай, если cron не успел.
 *
 * Смена пояса: даты хранятся строками; если после переезда на запад «сегодня»
 * оказалось раньше streakLastDate, серия просто не меняется.
 */

const DEFAULT_TZ = 'Europe/Moscow';
const FREEZE_EVERY = 7;
const FREEZES_MAX = 2;
const HISTORY_DAYS = 30;
// Вечерний пуш серии (I5): час по поясу участницы. Время ждёт подтверждения
// Анны (раздел 4 плана), поэтому env STREAK_PUSH_HOUR (0..23), по умолчанию 20.
const STREAK_PUSH_HOUR_DEFAULT = 20;

function streakPushHour(env = process.env) {
  const h = parseInt(env.STREAK_PUSH_HOUR, 10);
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : STREAK_PUSH_HOUR_DEFAULT;
}

/* ------------------------- даты и пояса ------------------------- */

const fmtCache = new Map();
function formatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

/** Корректный ли IANA-пояс ('Europe/Moscow', 'Asia/Tbilisi'). */
function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) {return false;}
  try {
    formatter(tz);
    return true;
  } catch (_e) {
    return false;
  }
}

function tzOf(user) {
  return user && isValidTimeZone(user.timezone) ? user.timezone : DEFAULT_TZ;
}

function parts(now, tz) {
  const out = {};
  for (const p of formatter(tz).formatToParts(now)) {out[p.type] = p.value;}
  return out;
}

/** 'YYYY-MM-DD' в поясе tz. */
function localDate(now, tz) {
  const p = parts(now, tz);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Час 0..23 в поясе tz. */
function localHour(now, tz) {
  return Number(parts(now, tz).hour) % 24;
}

/** Сдвиг даты 'YYYY-MM-DD' на n дней (календарь, без поясов). */
function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/* ------------------------- чистая логика ------------------------- */

function stateOf(user) {
  return {
    streakCurrent: (user && user.streakCurrent) || 0,
    streakBest: (user && user.streakBest) || 0,
    streakFreezes: (user && user.streakFreezes) || 0,
    streakLastDate: (user && user.streakLastDate) || null,
  };
}

/**
 * Закрыть пропущенные дни до «вчера» включительно.
 * @returns {{state, frozenDates: string[], reset: boolean, changed: boolean}}
 */
function settleState(state, today) {
  const s = { ...state };
  const yesterday = addDays(today, -1);
  if (s.streakCurrent < 1 || !s.streakLastDate || s.streakLastDate >= yesterday) {
    return { state: s, frozenDates: [], reset: false, changed: false };
  }
  const missed = [];
  for (let d = addDays(s.streakLastDate, 1); d <= yesterday; d = addDays(d, 1)) {
    missed.push(d);
    if (missed.length > FREEZES_MAX) {break;} // больше заморозок не бывает
  }
  if (missed.length <= s.streakFreezes) {
    s.streakFreezes -= missed.length;
    s.streakLastDate = yesterday;
    return { state: s, frozenDates: missed, reset: false, changed: true };
  }
  s.streakCurrent = 0;
  return { state: s, frozenDates: [], reset: true, changed: true };
}

/**
 * Засчитать «сегодня» (после settleState).
 * @returns {{state, changed: boolean, freezeEarned: boolean}}
 */
function countState(state, today) {
  const s = { ...state };
  if (s.streakLastDate && s.streakLastDate >= today) {
    return { state: s, changed: false, freezeEarned: false };
  }
  s.streakCurrent = s.streakLastDate === addDays(today, -1) ? s.streakCurrent + 1 : 1;
  s.streakBest = Math.max(s.streakBest, s.streakCurrent);
  s.streakLastDate = today;
  let freezeEarned = false;
  if (s.streakCurrent % FREEZE_EVERY === 0 && s.streakFreezes < FREEZES_MAX) {
    s.streakFreezes += 1;
    freezeEarned = true;
  }
  return { state: s, changed: true, freezeEarned };
}

/**
 * I2: сколько секунд прослушивания засчитать. Не больше реально прошедшего
 * времени с прошлого сохранения прогресса (prevSavedAt, по любой книге);
 * прошлого сохранения нет — 0.
 */
function cappedListenSeconds(claimed, prevSavedAt, now = new Date()) {
  const c = Math.floor(Number(claimed) || 0);
  if (c <= 0 || !prevSavedAt) {return 0;}
  const elapsed = Math.floor((now.getTime() - new Date(prevSavedAt).getTime()) / 1000);
  if (elapsed <= 0) {return 0;}
  return Math.min(c, elapsed);
}

/** Серия «на сейчас» без записи в БД — для чужого профиля. */
function effectiveStreak(user, now = new Date()) {
  const today = localDate(now, tzOf(user));
  return settleState(stateOf(user), today).state.streakCurrent;
}

/* ------------------------- запись в БД ------------------------- */

const USER_FIELDS = 'streakCurrent streakBest streakFreezes streakLastDate timezone isDeleted';

async function upsertDay(userId, date, update = {}) {
  const doc = { ...update, $setOnInsert: { userId, date, ...(update.$setOnInsert || {}) } };
  try {
    return await DailyActivity.findOneAndUpdate({ userId, date }, doc, { upsert: true, new: true }).lean();
  } catch (err) {
    if (err && err.code === 11000) {
      // параллельная вставка того же дня — повторяем уже как обновление
      return DailyActivity.findOneAndUpdate({ userId, date }, doc, { upsert: true, new: true }).lean();
    }
    throw err;
  }
}

/**
 * Записать новое состояние серии, только если streakLastDate не изменился с
 * момента чтения (защита от параллельного cron/запроса). true — записано.
 */
async function saveState(userId, prev, next) {
  const res = await User.updateOne(
    { _id: userId, streakLastDate: prev.streakLastDate },
    {
      $set: {
        streakCurrent: next.streakCurrent,
        streakBest: next.streakBest,
        streakFreezes: next.streakFreezes,
        streakLastDate: next.streakLastDate,
      },
    }
  );
  return !!(res && (res.matchedCount || res.n));
}

async function markFrozen(userId, dates) {
  for (const date of dates) {
    // eslint-disable-next-line no-await-in-loop
    await upsertDay(userId, date, { $set: { freezeUsed: true } });
  }
}

/**
 * Пересчитать пропуски одной участницы и сохранить. Возвращает итог состояния
 * и что произошло ({reset, frozen}).
 */
async function settleUser(user, now = new Date()) {
  let cur = user;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const today = localDate(now, tzOf(cur));
    const prev = stateOf(cur);
    const r = settleState(prev, today);
    if (!r.changed) {return { state: prev, reset: false, frozen: 0 };}
    // eslint-disable-next-line no-await-in-loop
    if (await saveState(cur._id, prev, r.state)) {
      // eslint-disable-next-line no-await-in-loop
      await markFrozen(cur._id, r.frozenDates);
      return { state: r.state, reset: r.reset, frozen: r.frozenDates.length };
    }
    // eslint-disable-next-line no-await-in-loop
    cur = await User.findById(user._id).select(USER_FIELDS).lean();
    if (!cur) {break;}
  }
  return { state: stateOf(cur), reset: false, frozen: 0 };
}

/**
 * Засчитать сегодняшний день участницы (единая точка, I3).
 * reason: 'listen' | 'read' | 'post'.
 * @returns {Promise<null|{newlyCounted, todayCounted, today, streakCurrent,
 *   streakBest, streakFreezes, freezeEarned}>} null — нет такой участницы.
 */
async function markDay(userId, reason, { now = new Date(), user = null } = {}) {
  let u = user || (await User.findById(userId).select(USER_FIELDS).lean());
  if (!u || u.isDeleted) {return null;}
  const today = localDate(now, tzOf(u));

  await upsertDay(userId, today);
  const flipped = await DailyActivity.findOneAndUpdate(
    { userId, date: today, counted: { $ne: true } },
    { $set: { counted: true, countedReason: reason } },
    { new: true }
  ).lean();

  if (!flipped) {
    const st = stateOf(u);
    return { newlyCounted: false, todayCounted: true, today, ...st, freezeEarned: false };
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const prev = stateOf(u);
    const settled = settleState(prev, today);
    const counted = countState(settled.state, today);
    if (!settled.changed && !counted.changed) {
      return { newlyCounted: true, todayCounted: true, today, ...prev, freezeEarned: false };
    }
    // eslint-disable-next-line no-await-in-loop
    if (await saveState(userId, prev, counted.state)) {
      // eslint-disable-next-line no-await-in-loop
      await markFrozen(userId, settled.frozenDates);
      // H4 (лента, R5): здесь событие «серия N дней» на 7/30/100.
      return {
        newlyCounted: true,
        todayCounted: true,
        today,
        ...counted.state,
        freezeEarned: counted.freezeEarned,
      };
    }
    // eslint-disable-next-line no-await-in-loop
    u = await User.findById(userId).select(USER_FIELDS).lean();
    if (!u) {return null;}
  }
  logger.warn('Серия: не удалось сохранить засчитанный день', { userId: String(userId) });
  return { newlyCounted: true, todayCounted: true, today, ...stateOf(u), freezeEarned: false };
}

/**
 * I2: прибавить реальное время прослушивания к сегодняшнему дню. С 13.12
 * (I7) день этим не засчитывается — только минуты для экрана серии.
 * seconds уже ограничены в routes/progress.js.
 */
async function addListening(userId, seconds, now = new Date()) {
  const u = await User.findById(userId).select(USER_FIELDS).lean();
  if (!u || u.isDeleted) {return null;}
  const today = localDate(now, tzOf(u));
  const day = await upsertDay(userId, today, seconds > 0 ? { $inc: { listenedSeconds: seconds } } : {});
  const st = settleState(stateOf(u), today).state;
  return { newlyCounted: false, todayCounted: !!(day && day.counted), today, ...st, freezeEarned: false };
}

/** I3: «Сегодня читала» — страницы по желанию (0 — без страниц), засчитать день. */
async function recordRead(userId, pages = 0, now = new Date()) {
  const u = await User.findById(userId).select(USER_FIELDS).lean();
  if (!u || u.isDeleted) {return null;}
  const today = localDate(now, tzOf(u));
  const p = Math.max(0, Math.floor(Number(pages) || 0));
  await upsertDay(userId, today, p > 0 ? { $inc: { readPages: p } } : {});
  return markDay(userId, 'read', { now, user: u });
}

/**
 * Удалить файл фото дня; отсутствие файла — не ошибка. С лентой (H7,
 * 18.12.2026) фото дня — это фото поста ленты (feed/...): его файл
 * принадлежит посту и удаляется вместе с ним, здесь трогаем только свои
 * файлы streak/... (до ленты фото дня хранилось там).
 */
async function removeDayPhoto(relPath) {
  if (!relPath || !String(relPath).startsWith('streak/')) {return;}
  try {
    await fs.promises.unlink(imageService.absoluteImagePath(relPath));
  } catch (_e) {
    // файла уже нет
  }
}

/**
 * I7: фото книги за сегодня. Одно фото дня: новое заменяет прежнее на экране
 * серии. Засчитывает день. С 18.12 (H7) relPath — фото поста ленты
 * (feed.service.publishPhoto); старый файл streak/... удаляется, файлы ленты
 * остаются у своих постов.
 */
async function recordPhoto(userId, relPath, now = new Date()) {
  const u = await User.findById(userId).select(USER_FIELDS).lean();
  if (!u || u.isDeleted) {
    await removeDayPhoto(relPath);
    return null;
  }
  const today = localDate(now, tzOf(u));
  await upsertDay(userId, today);
  const before = await DailyActivity.findOneAndUpdate(
    { userId, date: today },
    { $set: { photoStoragePath: relPath } },
    { new: false }
  ).lean();
  if (before && before.photoStoragePath && before.photoStoragePath !== relPath) {
    await removeDayPhoto(before.photoStoragePath);
  }
  return markDay(userId, 'photo', { now, user: u });
}

/**
 * H7: пост ленты удалён — убрать его фото из дней серии. День остаётся
 * засчитанным, на экране серии просто нет картинки.
 */
async function forgetDayPhoto(userId, relPaths) {
  const paths = (relPaths || []).filter(Boolean);
  if (paths.length === 0) {return;}
  await DailyActivity.updateMany(
    { userId, photoStoragePath: { $in: paths } },
    { $set: { photoStoragePath: null } }
  );
}

function photoUrlOf(relPath) {
  return relPath ? imageService.generateImageSignedUrl(relPath) : null;
}

/**
 * I3: GET /api/streak — серия, заморозки, сегодня, последние 30 дней
 * (от старых к новым).
 */
async function getStreak(userId, now = new Date()) {
  const u = await User.findById(userId).select(USER_FIELDS).lean();
  if (!u || u.isDeleted) {return null;}
  const tz = tzOf(u);
  const today = localDate(now, tz);
  const { state } = await settleUser(u, now);
  const from = addDays(today, -(HISTORY_DAYS - 1));
  const rows = await DailyActivity.find({ userId, date: { $gte: from, $lte: today } })
    .select('date counted freezeUsed listenedSeconds readPages photoStoragePath')
    .lean();
  const byDate = new Map(rows.map((r) => [r.date, r]));
  const days = [];
  for (let i = 0; i < HISTORY_DAYS; i += 1) {
    const date = addDays(from, i);
    const r = byDate.get(date);
    days.push({
      date,
      counted: !!(r && r.counted),
      freezeUsed: !!(r && r.freezeUsed),
      photo: !!(r && r.photoStoragePath),
    });
  }
  const t = byDate.get(today);
  return {
    current: state.streakCurrent,
    best: state.streakBest,
    freezes: state.streakFreezes,
    freezesMax: FREEZES_MAX,
    todayCounted: !!(t && t.counted),
    today,
    timezone: tz,
    todayListenedSeconds: (t && t.listenedSeconds) || 0,
    todayReadPages: (t && t.readPages) || 0,
    todayPhotoUrl: photoUrlOf(t && t.photoStoragePath),
    days,
  };
}

/* ------------------------- cron (I4, I5) ------------------------- */

/**
 * I4: ночной пересчёт — у всех с идущей серией закрыть пропущенные дни
 * заморозкой или сбросить. Запускается ежечасно: каждая участница
 * обрабатывается в первый запуск после своей полуночи, повторы ничего не меняют.
 */
async function runNightly(now = new Date()) {
  const users = await User.find({ streakCurrent: { $gte: 1 }, isDeleted: { $ne: true } })
    .select(USER_FIELDS)
    .lean();
  let frozen = 0;
  let reset = 0;
  for (const u of users) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const r = await settleUser(u, now);
      if (r.reset) {reset += 1;}
      if (r.frozen) {frozen += 1;}
    } catch (err) {
      logger.warn('Серия: ночной пересчёт не удался', { userId: String(u._id), message: err.message });
    }
  }
  return { checked: users.length, frozen, reset };
}

/** «день / дня / дней». */
function pluralDays(n) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) {return 'дней';}
  if (b === 1) {return 'день';}
  if (b >= 2 && b <= 4) {return 'дня';}
  return 'дней';
}

function streakPushText(n) {
  return `Серия ${n} ${pluralDays(n)}. Отметьте сегодняшнее чтение, и она продолжится`;
}

const PUSH_USER_FIELDS = `${USER_FIELDS} devices pushToken pushSettings streakPushDate`;

/**
 * I5: вечерний пуш серии. Ежечасно; получают те, у кого сейчас STREAK_PUSH_HOUR
 * по их поясу, серия ≥1 (после пересчёта пропусков), сегодня не засчитано,
 * pushSettings.streak не выключен, пуш сегодня ещё не уходил (streakPushDate).
 * Отдельный пуш, с цитатой дня не объединяется (решение Анны 26.10).
 */
async function sendEveningPush(now = new Date(), hour = streakPushHour()) {
  const users = await User.find({
    streakCurrent: { $gte: 1 },
    isDeleted: { $ne: true },
    'pushSettings.streak': { $ne: false },
  })
    .select(PUSH_USER_FIELDS)
    .lean();

  const due = [];
  for (const u of users) {
    const tz = tzOf(u);
    if (localHour(now, tz) !== hour) {continue;}
    const today = localDate(now, tz);
    if (u.streakPushDate === today) {continue;}
    const st = settleState(stateOf(u), today).state;
    if (st.streakCurrent < 1 || (st.streakLastDate && st.streakLastDate >= today)) {continue;}
    due.push({ user: u, today, n: st.streakCurrent });
  }
  if (!due.length) {return { candidates: users.length, sent: 0 };}

  // Засчитано сегодня (в том числе после переезда на запад) — без пуша.
  const counted = await DailyActivity.find({
    $or: due.map((d) => ({ userId: d.user._id, date: d.today })),
    counted: true,
  })
    .select('userId date')
    .lean();
  const countedKeys = new Set(counted.map((c) => `${c.userId}:${c.date}`));

  const groups = new Map(); // n → users
  for (const d of due) {
    if (countedKeys.has(`${d.user._id}:${d.today}`)) {continue;}
    // Отметка ДО отправки и только если её ещё нет — повторный запуск не задвоит.
    // eslint-disable-next-line no-await-in-loop
    const mark = await User.updateOne(
      { _id: d.user._id, streakPushDate: { $ne: d.today } },
      { $set: { streakPushDate: d.today } }
    );
    if (!mark || !(mark.modifiedCount || mark.nModified)) {continue;}
    if (!groups.has(d.n)) {groups.set(d.n, []);}
    groups.get(d.n).push(d.user);
  }

  let sent = 0;
  for (const [n, list] of groups) {
    // eslint-disable-next-line no-await-in-loop
    const r = await pushService.sendToUsers(
      list,
      { title: 'ЧИТАТЕЛЬ', body: streakPushText(n), data: { type: 'streak' } },
      'streak'
    );
    sent += (r && r.sent) || 0;
  }
  return { candidates: users.length, sent };
}

/** A4: удаление аккаунта — вся дневная активность и фото дня. */
async function deleteUserActivity(userId) {
  const rows = await DailyActivity.find({ userId, photoStoragePath: { $ne: null } })
    .select('photoStoragePath')
    .lean();
  await Promise.all(rows.map((r) => removeDayPhoto(r.photoStoragePath)));
  try {
    await fs.promises.rm(imageService.streakDir(userId), { recursive: true, force: true });
  } catch (_e) {
    // не критично
  }
  await DailyActivity.deleteMany({ userId });
}

module.exports = {
  DEFAULT_TZ,
  FREEZES_MAX,
  streakPushHour,
  isValidTimeZone,
  tzOf,
  localDate,
  localHour,
  addDays,
  settleState,
  countState,
  effectiveStreak,
  cappedListenSeconds,
  settleUser,
  markDay,
  addListening,
  recordRead,
  recordPhoto,
  forgetDayPhoto,
  getStreak,
  runNightly,
  sendEveningPush,
  pluralDays,
  streakPushText,
  deleteUserActivity,
};
