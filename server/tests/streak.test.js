/**
 * Серия (UPDATES-PLAN I1–I7), 10.12.2026, условия дня — 13.12 (Анна, I7):
 * день засчитывают фото книги (одно в день) или «Сегодня читала» (страницы
 * по желанию); прослушивание только копит минуты для экрана серии.
 * Заморозка: 7 дней подряд = 1, максимум 2. Вечерний пуш — отдельный, только
 * тем, у кого идёт серия и сегодня ещё не засчитано.
 *
 * Переписано 14.12.2026: прежняя версия файла пропала вместе с рабочей копией.
 * БД не нужна: User и DailyActivity — простые хранилища в памяти ниже.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'streak-test-'));

jest.mock('../src/config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/services/push.service', () => ({
  sendToUsers: jest.fn(async (list) => ({ sent: list.length })),
}));
jest.mock('../src/services/image.service', () => {
  const p = require('path');
  return {
    absoluteImagePath: (rel) => p.join(global.__STREAK_TMP__, rel),
    streakDir: (userId) => p.join(global.__STREAK_TMP__, 'streak', String(userId)),
    generateImageSignedUrl: (rel) => `https://api.test/img/${rel}?sig=1`,
  };
});

// ---- хранилища в памяти ----
const db = { users: new Map(), days: new Map() };
const keyOf = (userId, date) => `${userId}:${date}`;
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const query = (value) => {
  const q = {};
  q.select = () => q;
  q.lean = () => Promise.resolve(clone(value));
  q.then = (res, rej) => Promise.resolve(clone(value)).then(res, rej);
  return q;
};
const matchField = (doc, k, cond) => {
  const v = k.split('.').reduce((o, part) => (o == null ? undefined : o[part]), doc);
  if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
    if ('$ne' in cond) {return v !== cond.$ne && !(cond.$ne === null && v === undefined);}
    if ('$gte' in cond || '$lte' in cond) {
      return (!('$gte' in cond) || v >= cond.$gte) && (!('$lte' in cond) || v <= cond.$lte);
    }
  }
  return String(v) === String(cond);
};
const matches = (doc, filter) => Object.entries(filter).every(([k, cond]) => {
  if (k === '$or') {return cond.some((f) => matches(doc, f));}
  return matchField(doc, k, cond);
});

jest.mock('../src/models/User', () => ({
  findById: jest.fn((id) => query(global.__STREAK_DB__.users.get(String(id)) || null)),
  find: jest.fn((filter) => query([...global.__STREAK_DB__.users.values()].filter((u) => global.__STREAK_MATCH__(u, filter)))),
  updateOne: jest.fn(async (filter, update) => {
    const u = global.__STREAK_DB__.users.get(String(filter._id));
    const { _id, ...rest } = filter;
    if (!u || !global.__STREAK_MATCH__(u, rest)) {return { matchedCount: 0, modifiedCount: 0 };}
    Object.assign(u, update.$set);
    return { matchedCount: 1, modifiedCount: 1 };
  }),
}));

jest.mock('../src/models/DailyActivity', () => {
  const blank = (userId, date) => ({
    userId, date, listenedSeconds: 0, readPages: 0, photoStoragePath: null,
    posted: false, counted: false, countedReason: null, freezeUsed: false,
  });
  return {
    findOneAndUpdate: jest.fn((filter, update, opts = {}) => {
      const days = global.__STREAK_DB__.days;
      const k = `${filter.userId}:${filter.date}`;
      let doc = days.get(k);
      if (doc && !global.__STREAK_MATCH__(doc, filter)) {doc = null;}
      if (!doc && !(opts.upsert && !days.has(k))) {return query(null);}
      const before = doc ? JSON.parse(JSON.stringify(doc)) : null;
      if (!doc) {
        doc = { ...blank(filter.userId, filter.date), ...((update && update.$setOnInsert) || {}) };
        days.set(k, doc);
      }
      Object.entries((update && update.$inc) || {}).forEach(([f, n]) => { doc[f] = (doc[f] || 0) + n; });
      Object.assign(doc, (update && update.$set) || {});
      return query(opts.new === false ? before : doc);
    }),
    find: jest.fn((filter) => query([...global.__STREAK_DB__.days.values()].filter((d) => global.__STREAK_MATCH__(d, filter)))),
    deleteMany: jest.fn(async (filter) => {
      for (const [k, d] of global.__STREAK_DB__.days) {
        if (global.__STREAK_MATCH__(d, filter)) {global.__STREAK_DB__.days.delete(k);}
      }
    }),
  };
});

global.__STREAK_TMP__ = TMP;
global.__STREAK_DB__ = db;
global.__STREAK_MATCH__ = matches;

const s = require('../src/services/streak.service');
const pushService = require('../src/services/push.service');

const U = '64a0000000000000000000a1';
const V = '64a0000000000000000000a2';
// Момент «date, hourMsk:00 по Москве» (Москва = UTC+3).
const at = (date, hourMsk = 12) => new Date(Date.parse(`${date}T00:00:00Z`) + (hourMsk - 3) * 3600000);

function addUser(id, fields = {}) {
  db.users.set(id, {
    _id: id, streakCurrent: 0, streakBest: 0, streakFreezes: 0, streakLastDate: null,
    timezone: null, isDeleted: false, pushSettings: {}, streakPushDate: null, ...fields,
  });
  return db.users.get(id);
}
const day = (id, date) => db.days.get(keyOf(id, date));
const touch = (rel) => {
  const abs = path.join(TMP, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, 'jpg');
  return abs;
};

beforeEach(() => {
  db.users.clear();
  db.days.clear();
  jest.clearAllMocks();
});
afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }));

/* ------------------------------ даты и пояса ------------------------------ */

describe('даты и пояса', () => {
  test('сутки — по поясу участницы, без пояса — Москва', () => {
    const now = new Date('2026-12-15T21:30:00Z'); // 00:30 по Москве и 01:30 в Тбилиси
    expect(s.localDate(now, 'Europe/Moscow')).toBe('2026-12-16');
    expect(s.localDate(now, 'Europe/Lisbon')).toBe('2026-12-15');
    expect(s.tzOf({ timezone: 'Asia/Tbilisi' })).toBe('Asia/Tbilisi');
    expect(s.tzOf({ timezone: 'Mars/Base' })).toBe(s.DEFAULT_TZ);
    expect(s.tzOf(null)).toBe('Europe/Moscow');
    expect(s.localHour(now, 'Asia/Tbilisi')).toBe(1);
  });

  test('isValidTimeZone и addDays через границы месяца и года', () => {
    expect(s.isValidTimeZone('Asia/Tbilisi')).toBe(true);
    expect(s.isValidTimeZone('nope/zone')).toBe(false);
    expect(s.isValidTimeZone('')).toBe(false);
    expect(s.addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(s.addDays('2027-03-01', -1)).toBe('2027-02-28');
  });

  test('час вечернего пуша из env, по умолчанию 20', () => {
    expect(s.streakPushHour({})).toBe(20);
    expect(s.streakPushHour({ STREAK_PUSH_HOUR: '9' })).toBe(9);
    expect(s.streakPushHour({ STREAK_PUSH_HOUR: '24' })).toBe(20);
    expect(s.streakPushHour({ STREAK_PUSH_HOUR: 'x' })).toBe(20);
  });
});

/* ------------------------------ чистая логика ------------------------------ */

describe('засчёт дня и заморозки', () => {
  const st = (o) => ({ streakCurrent: 0, streakBest: 0, streakFreezes: 0, streakLastDate: null, ...o });

  test('первый день — 1, следующий подряд — +1, тот же день повторно — без изменений', () => {
    let r = s.countState(st(), '2026-12-15');
    expect(r.state).toMatchObject({ streakCurrent: 1, streakBest: 1, streakLastDate: '2026-12-15' });
    r = s.countState(r.state, '2026-12-16');
    expect(r.state.streakCurrent).toBe(2);
    const again = s.countState(r.state, '2026-12-16');
    expect(again.changed).toBe(false);
  });

  test('каждые 7 дней подряд — заморозка, копится максимум 2', () => {
    let r = s.countState(st({ streakCurrent: 6, streakBest: 6, streakLastDate: '2026-12-14' }), '2026-12-15');
    expect(r).toMatchObject({ freezeEarned: true, state: { streakCurrent: 7, streakFreezes: 1 } });
    r = s.countState(st({ streakCurrent: 13, streakFreezes: 1, streakLastDate: '2026-12-14' }), '2026-12-15');
    expect(r.state.streakFreezes).toBe(2);
    r = s.countState(st({ streakCurrent: 20, streakFreezes: 2, streakLastDate: '2026-12-14' }), '2026-12-15');
    expect(r).toMatchObject({ freezeEarned: false, state: { streakCurrent: 21, streakFreezes: 2 } });
  });

  test('лучшая серия не уменьшается, после разрыва серия начинается с 1', () => {
    const r = s.countState(st({ streakCurrent: 0, streakBest: 12, streakLastDate: '2026-12-01' }), '2026-12-15');
    expect(r.state).toMatchObject({ streakCurrent: 1, streakBest: 12 });
  });

  test('пропуск: хватает заморозок — дни закрыты, серия держится', () => {
    const r = s.settleState(st({ streakCurrent: 9, streakFreezes: 2, streakLastDate: '2026-12-12' }), '2026-12-15');
    expect(r).toMatchObject({ reset: false, changed: true, frozenDates: ['2026-12-13', '2026-12-14'] });
    expect(r.state).toMatchObject({ streakCurrent: 9, streakFreezes: 0, streakLastDate: '2026-12-14' });
  });

  test('пропуск: заморозок не хватает на все дни — серия 0, заморозки остаются', () => {
    const r = s.settleState(st({ streakCurrent: 9, streakFreezes: 1, streakLastDate: '2026-12-12' }), '2026-12-15');
    expect(r).toMatchObject({ reset: true, frozenDates: [] });
    expect(r.state).toMatchObject({ streakCurrent: 0, streakFreezes: 1 });
    const long = s.settleState(st({ streakCurrent: 30, streakFreezes: 2, streakLastDate: '2026-11-01' }), '2026-12-15');
    expect(long.reset).toBe(true);
  });

  test('вчера засчитано или серии нет — пересчёт ничего не меняет', () => {
    expect(s.settleState(st({ streakCurrent: 3, streakLastDate: '2026-12-14' }), '2026-12-15').changed).toBe(false);
    expect(s.settleState(st({ streakCurrent: 0, streakLastDate: '2026-12-01' }), '2026-12-15').changed).toBe(false);
    // После переезда на запад «сегодня» раньше последнего дня — без изменений.
    expect(s.settleState(st({ streakCurrent: 3, streakLastDate: '2026-12-16' }), '2026-12-15').changed).toBe(false);
  });

  test('effectiveStreak — серия на сейчас без записи в БД', () => {
    const now = at('2026-12-15');
    expect(s.effectiveStreak({ streakCurrent: 4, streakLastDate: '2026-12-14' }, now)).toBe(4);
    expect(s.effectiveStreak({ streakCurrent: 4, streakLastDate: '2026-12-12' }, now)).toBe(0);
    expect(s.effectiveStreak({ streakCurrent: 4, streakFreezes: 2, streakLastDate: '2026-12-12' }, now)).toBe(4);
  });

  test('прослушанные секунды не больше реально прошедшего времени', () => {
    const now = new Date('2026-12-15T10:00:00Z');
    expect(s.cappedListenSeconds(300, new Date('2026-12-15T09:58:00Z'), now)).toBe(120);
    expect(s.cappedListenSeconds(60, new Date('2026-12-15T09:00:00Z'), now)).toBe(60);
    expect(s.cappedListenSeconds(60, null, now)).toBe(0);
    expect(s.cappedListenSeconds(-5, new Date('2026-12-15T09:00:00Z'), now)).toBe(0);
  });

  test('текст пуша: «день / дня / дней»', () => {
    expect([1, 2, 5, 11, 21, 22, 112].map(s.pluralDays)).toEqual(['день', 'дня', 'дней', 'дней', 'день', 'дня', 'дней']);
    expect(s.streakPushText(3)).toBe('Серия 3 дня. Отметьте сегодняшнее чтение, и она продолжится');
  });
});

/* ------------------------------ запись дня ------------------------------ */

describe('«Сегодня читала» и фото дня (I3, I7)', () => {
  test('«Сегодня читала» без страниц засчитывает день, повтор в тот же день — нет', async () => {
    addUser(U);
    const r = await s.recordRead(U, 0, at('2026-12-15'));
    expect(r).toMatchObject({ newlyCounted: true, todayCounted: true, today: '2026-12-15', streakCurrent: 1 });
    expect(day(U, '2026-12-15')).toMatchObject({ counted: true, countedReason: 'read', readPages: 0 });
    const again = await s.recordRead(U, 40, at('2026-12-15', 18));
    expect(again).toMatchObject({ newlyCounted: false, streakCurrent: 1 });
    expect(day(U, '2026-12-15').readPages).toBe(40);
    expect(db.users.get(U).streakCurrent).toBe(1);
  });

  test('дни подряд складываются, на 7-й день — заморозка', async () => {
    addUser(U, { streakCurrent: 6, streakBest: 6, streakLastDate: '2026-12-14' });
    const r = await s.recordRead(U, 10, at('2026-12-15'));
    expect(r).toMatchObject({ streakCurrent: 7, streakBest: 7, streakFreezes: 1, freezeEarned: true });
    expect(db.users.get(U)).toMatchObject({ streakCurrent: 7, streakFreezes: 1, streakLastDate: '2026-12-15' });
  });

  test('пропуск закрывается заморозкой при засчёте, закрытый день помечен', async () => {
    addUser(U, { streakCurrent: 8, streakBest: 8, streakFreezes: 1, streakLastDate: '2026-12-13' });
    const r = await s.recordRead(U, 0, at('2026-12-15'));
    expect(r).toMatchObject({ streakCurrent: 9, streakFreezes: 0 });
    expect(day(U, '2026-12-14')).toMatchObject({ freezeUsed: true, counted: false });
  });

  test('фото дня засчитывает день; второе фото заменяет первое, старый файл удаляется', async () => {
    addUser(U);
    const first = `streak/${U}/a.jpg`;
    const second = `streak/${U}/b.jpg`;
    const firstAbs = touch(first);
    const secondAbs = touch(second);
    const r = await s.recordPhoto(U, first, at('2026-12-15'));
    expect(r).toMatchObject({ newlyCounted: true, streakCurrent: 1 });
    expect(day(U, '2026-12-15')).toMatchObject({ photoStoragePath: first, countedReason: 'photo' });
    const r2 = await s.recordPhoto(U, second, at('2026-12-15', 20));
    expect(r2.newlyCounted).toBe(false);
    expect(day(U, '2026-12-15').photoStoragePath).toBe(second);
    expect(fs.existsSync(firstAbs)).toBe(false);
    expect(fs.existsSync(secondAbs)).toBe(true);
  });

  test('фото от удалённого аккаунта не сохраняется, файл стирается', async () => {
    addUser(U, { isDeleted: true });
    const rel = `streak/${U}/x.jpg`;
    const abs = touch(rel);
    expect(await s.recordPhoto(U, rel, at('2026-12-15'))).toBeNull();
    expect(fs.existsSync(abs)).toBe(false);
    expect(await s.recordRead(V, 0, at('2026-12-15'))).toBeNull();
  });

  test('прослушивание день НЕ засчитывает (Анна 13.12), только копит минуты', async () => {
    addUser(U, { streakCurrent: 3, streakBest: 3, streakLastDate: '2026-12-14' });
    const r = await s.addListening(U, 900, at('2026-12-15'));
    expect(r).toMatchObject({ newlyCounted: false, todayCounted: false, streakCurrent: 3 });
    await s.addListening(U, 300, at('2026-12-15', 13));
    expect(day(U, '2026-12-15')).toMatchObject({ listenedSeconds: 1200, counted: false });
    expect(db.users.get(U).streakLastDate).toBe('2026-12-14');
  });

  test('день считается по поясу участницы', async () => {
    addUser(U, { timezone: 'Asia/Tbilisi', streakCurrent: 1, streakBest: 1, streakLastDate: '2026-12-15' });
    // 23:30 по Москве 15.12 = 00:30 в Тбилиси 16.12 — уже следующий день.
    const r = await s.recordRead(U, 0, new Date('2026-12-15T20:30:00Z'));
    expect(r).toMatchObject({ today: '2026-12-16', streakCurrent: 2 });
  });
});

/* ------------------------------ экран серии ------------------------------ */

describe('GET /api/streak — экран серии', () => {
  test('30 дней от старых к новым, сегодня, фото дня, заморозки', async () => {
    addUser(U, { streakCurrent: 2, streakBest: 5, streakFreezes: 1, streakLastDate: '2026-12-14' });
    db.days.set(keyOf(U, '2026-12-14'), { userId: U, date: '2026-12-14', counted: true, freezeUsed: false, photoStoragePath: null });
    db.days.set(keyOf(U, '2026-12-15'), {
      userId: U, date: '2026-12-15', counted: true, freezeUsed: false, listenedSeconds: 600, readPages: 12,
      photoStoragePath: `streak/${U}/p.jpg`,
    });
    db.days.set(keyOf(U, '2026-10-01'), { userId: U, date: '2026-10-01', counted: true });
    const g = await s.getStreak(U, at('2026-12-15'));
    expect(g).toMatchObject({
      current: 2, best: 5, freezes: 1, freezesMax: 2, todayCounted: true, today: '2026-12-15',
      timezone: 'Europe/Moscow', todayListenedSeconds: 600, todayReadPages: 12,
      todayPhotoUrl: `https://api.test/img/streak/${U}/p.jpg?sig=1`,
    });
    expect(g.days).toHaveLength(30);
    expect(g.days[0].date).toBe('2026-11-16');
    expect(g.days[29]).toEqual({ date: '2026-12-15', counted: true, freezeUsed: false, photo: true });
    expect(g.days[28]).toEqual({ date: '2026-12-14', counted: true, freezeUsed: false, photo: false });
  });

  test('при открытии экрана пропуски пересчитываются и сохраняются', async () => {
    addUser(U, { streakCurrent: 4, streakBest: 4, streakFreezes: 0, streakLastDate: '2026-12-12' });
    const g = await s.getStreak(U, at('2026-12-15'));
    expect(g).toMatchObject({ current: 0, best: 4, todayCounted: false, todayPhotoUrl: null });
    expect(db.users.get(U).streakCurrent).toBe(0);
  });

  test('удалённый аккаунт — null', async () => {
    addUser(U, { isDeleted: true });
    expect(await s.getStreak(U, at('2026-12-15'))).toBeNull();
  });
});

/* ------------------------------ ночной пересчёт и пуш ------------------------------ */

describe('ночной пересчёт (I4)', () => {
  test('сброс без заморозок, заморозка при наличии, без серии — не трогаем', async () => {
    addUser(U, { streakCurrent: 5, streakFreezes: 0, streakLastDate: '2026-12-13' });
    addUser(V, { streakCurrent: 5, streakFreezes: 1, streakLastDate: '2026-12-13' });
    addUser('64a0000000000000000000a3', { streakCurrent: 0, streakLastDate: '2026-11-01' });
    const r = await s.runNightly(at('2026-12-15', 1));
    expect(r).toEqual({ checked: 2, frozen: 1, reset: 1 });
    expect(db.users.get(U).streakCurrent).toBe(0);
    expect(db.users.get(V)).toMatchObject({ streakCurrent: 5, streakFreezes: 0, streakLastDate: '2026-12-14' });
    expect(day(V, '2026-12-14').freezeUsed).toBe(true);
    // Повторный запуск в тот же день ничего не меняет.
    expect(await s.runNightly(at('2026-12-15', 2))).toEqual({ checked: 1, frozen: 0, reset: 0 });
  });
});

describe('вечерний пуш серии (I5)', () => {
  const evening = at('2026-12-15', 20);

  test('уходит в 20:00 по поясу тем, у кого серия и сегодня не засчитано; один раз в день', async () => {
    addUser(U, { streakCurrent: 3, streakLastDate: '2026-12-14' });
    const r = await s.sendEveningPush(evening, 20);
    expect(r.sent).toBe(1);
    const [list, payload, kind] = pushService.sendToUsers.mock.calls[0];
    expect(list.map((u) => u._id)).toEqual([U]);
    expect(payload).toEqual({ title: 'ЧИТАТЕЛЬ', body: s.streakPushText(3), data: { type: 'streak' } });
    expect(kind).toBe('streak');
    expect(db.users.get(U).streakPushDate).toBe('2026-12-15');
    expect((await s.sendEveningPush(evening, 20)).sent).toBe(0);
  });

  test('не уходит: не тот час, сегодня засчитано, серия оборвалась, пуш серии выключен', async () => {
    addUser(U, { streakCurrent: 3, streakLastDate: '2026-12-14', timezone: 'Asia/Tbilisi' }); // там 21:00
    addUser(V, { streakCurrent: 3, streakLastDate: '2026-12-15' }); // сегодня уже засчитано
    addUser('64a0000000000000000000a3', { streakCurrent: 3, streakLastDate: '2026-12-10' }); // серия оборвалась
    addUser('64a0000000000000000000a4', { streakCurrent: 3, streakLastDate: '2026-12-14', pushSettings: { streak: false } });
    addUser('64a0000000000000000000a5', { streakCurrent: 3, streakLastDate: '2026-12-14' });
    db.days.set(keyOf('64a0000000000000000000a5', '2026-12-15'), { userId: '64a0000000000000000000a5', date: '2026-12-15', counted: true });
    const r = await s.sendEveningPush(evening, 20);
    expect(r.sent).toBe(0);
    expect(pushService.sendToUsers).not.toHaveBeenCalled();
  });
});

/* ------------------------------ удаление аккаунта ------------------------------ */

describe('удаление аккаунта (A4)', () => {
  test('стирает всю дневную активность и фото дня, чужие дни не трогает', async () => {
    const rel = `streak/${U}/p.jpg`;
    const abs = touch(rel);
    db.days.set(keyOf(U, '2026-12-14'), { userId: U, date: '2026-12-14', photoStoragePath: rel });
    db.days.set(keyOf(U, '2026-12-15'), { userId: U, date: '2026-12-15', photoStoragePath: null });
    db.days.set(keyOf(V, '2026-12-15'), { userId: V, date: '2026-12-15', photoStoragePath: null });
    await s.deleteUserActivity(U);
    expect(fs.existsSync(abs)).toBe(false);
    expect(fs.existsSync(path.join(TMP, 'streak', U))).toBe(false);
    expect([...db.days.keys()]).toEqual([keyOf(V, '2026-12-15')]);
  });
});
