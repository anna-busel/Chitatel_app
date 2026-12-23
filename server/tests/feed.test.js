/**
 * Лента фото на Главной (UPDATES-PLAN H, 18.12.2026).
 *
 * - H2: публикация фото с превью, подписью и книгой; правила сообщества, бан,
 *   мьют, лимит 10 фото в сутки;
 * - H3: лента по курсору (без скрытых, заблокированных в обе стороны,
 *   забаненных), лента одной участницы, истории за 24 часа по людям;
 * - H7: фото засчитывает день серии, фото дня с экрана серии уходит в ленту;
 * - H8: лайки;
 * - жалоба (POST /api/reports, feed_post), скрытие Анной, удаление своего
 *   поста и всего вместе с аккаунтом (A4).
 *
 * БД не нужна: модели — хранилища в памяти ниже, файлы — во временной папке.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

global.__FEED_TMP__ = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-test-'));

jest.mock('../src/config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/middleware/auth', () => {
  const { AppError } = jest.requireActual('../src/middleware/error');
  return {
    requireAuth: (req, _res, next) => {
      const id = req.headers['x-test-user'];
      if (!id) {return next(new AppError('UNAUTHORIZED', 'Токен не предоставлен', 401));}
      req.user = { userId: id };
      return next();
    },
  };
});
jest.mock('../src/services/image.service', () => {
  const p = require('path');
  let n = 0;
  return {
    MAX_FILE_SIZE_BYTES: 1024 * 1024,
    absoluteImagePath: (rel) => p.join(global.__FEED_TMP__, rel),
    feedDir: (userId) => p.join(global.__FEED_TMP__, 'feed', String(userId)),
    relativeFeedPath: (userId, file) => p.posix.join('feed', String(userId), file),
    generateImageFileName: (ext) => { n += 1; return `f${n}.${ext}`; },
    generateImageSignedUrl: (rel) => `https://api.test/images/${rel}?sig=1`,
    normalizeUpload: async ({ buffer, mimetype }) => (mimetype === 'image/jpeg' ? { buffer, ext: 'jpg' } : null),
  };
});
jest.mock('../src/services/streak.service', () => ({
  recordPhoto: jest.fn(async () => ({ newlyCounted: true, freezeEarned: false })),
  forgetDayPhoto: jest.fn(async () => {}),
  getStreak: jest.fn(async () => ({ current: 1 })),
}));

/* ------------------------ хранилища в памяти ------------------------ */

const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const S = (v) => (v == null ? v : String(v));

function test1(v, cond) {
  if (cond instanceof Date) {return v != null && new Date(v).getTime() === cond.getTime();}
  if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond._bsontype)) {
    return Object.entries(cond).every(([op, arg]) => {
      if (op === '$in') {return arg.map(S).includes(S(v));}
      if (op === '$nin') {return !arg.map(S).includes(S(v));}
      if (op === '$ne') {return S(v) !== S(arg);}
      if (op === '$gt') {return v > (arg instanceof Date ? arg.toISOString() : arg);}
      if (op === '$gte') {return v >= (arg instanceof Date ? arg.toISOString() : arg);}
      if (op === '$lt') {return v < (arg instanceof Date ? arg.toISOString() : arg);}
      throw new Error(`op ${op}`);
    });
  }
  if (Array.isArray(v)) {return v.map(S).includes(S(cond));}
  if (cond === null) {return v == null;}
  return S(v) === S(cond);
}
function matches(doc, filter) {
  return Object.entries(filter || {}).every(([k, cond]) => {
    if (k === '$or') {return cond.some((f) => matches(doc, f));}
    if (k === 'createdAt' && cond instanceof Date) {return doc.createdAt === cond.toISOString();}
    return test1(doc[k], cond);
  });
}
global.__FEED_MATCH__ = matches;

function makeStore(defaults = {}, { unique = null } = {}) {
  const store = [];
  let seq = 0;
  const M = global.__FEED_MATCH__;
  const newId = () => { seq += 1; return `${defaults.__prefix || '6a'}${String(seq).padStart(22 - (defaults.__prefix || '6a').length + 2, '0')}`.slice(0, 24); };
  const q = (getter) => {
    const st = { sort: null, limit: null };
    const run = () => {
      let rows = getter();
      if (Array.isArray(rows) && st.sort) {
        const keys = Object.entries(st.sort);
        rows = rows.slice().sort((a, b) => {
          for (const [k, dir] of keys) {
            if (S(a[k]) < S(b[k])) {return -dir;}
            if (S(a[k]) > S(b[k])) {return dir;}
          }
          return 0;
        });
      }
      if (Array.isArray(rows) && st.limit != null) {rows = rows.slice(0, st.limit);}
      return clone(rows);
    };
    const o = {
      select: () => o,
      populate: () => o,
      sort: (s) => { st.sort = s; return o; },
      limit: (n) => { st.limit = n; return o; },
      lean: () => Promise.resolve(run()),
      then: (res, rej) => Promise.resolve(run()).then(res, rej),
    };
    return o;
  };
  const apply = (doc, update) => {
    Object.assign(doc, (update && update.$set) || {});
    for (const [k, n] of Object.entries((update && update.$inc) || {})) {doc[k] = (doc[k] || 0) + n;}
  };
  const api = {
    __store: store,
    create: jest.fn(async (data) => {
      if (unique && store.some((d) => unique.every((k) => S(d[k]) === S(data[k])))) {
        const e = new Error('dup'); e.code = 11000; throw e;
      }
      const doc = { ...clone(defaults), _id: newId(), createdAt: new Date().toISOString(), ...clone(data) };
      delete doc.__prefix;
      store.push(doc);
      return { ...clone(doc), toObject: () => clone(doc) };
    }),
    find: jest.fn((f) => q(() => store.filter((d) => M(d, f)))),
    findOne: jest.fn((f) => q(() => store.find((d) => M(d, f)) || null)),
    findById: jest.fn((id) => q(() => store.find((d) => S(d._id) === S(id)) || null)),
    countDocuments: jest.fn(async (f) => store.filter((d) => M(d, f)).length),
    updateOne: jest.fn(async (f, u) => { const d = store.find((x) => M(x, f)); if (d) {apply(d, u);} return { matchedCount: d ? 1 : 0 }; }),
    updateMany: jest.fn(async (f, u) => { const ds = store.filter((x) => M(x, f)); ds.forEach((d) => apply(d, u)); return { matchedCount: ds.length }; }),
    findOneAndUpdate: jest.fn((f, u) => q(() => { const d = store.find((x) => M(x, f)); if (d) {apply(d, u);} return d || null; })),
    deleteOne: jest.fn(async (f) => { const i = store.findIndex((d) => M(d, f)); if (i >= 0) {store.splice(i, 1);} return { deletedCount: i >= 0 ? 1 : 0 }; }),
    deleteMany: jest.fn(async (f) => { let c = 0; for (let i = store.length - 1; i >= 0; i -= 1) { if (M(store[i], f)) { store.splice(i, 1); c += 1; } } return { deletedCount: c }; }),
  };
  return api;
}
global.__FEED_STORE__ = makeStore;

jest.mock('../src/models/FeedPost', () => global.__FEED_STORE__({
  __prefix: '6f', type: 'photo', source: 'feed', photoStoragePath: null, previewStoragePath: null,
  width: null, height: null, caption: '', bookId: null, shelfItemId: null, likeCount: 0,
  reportCount: 0, isHidden: false, hiddenAt: null,
}));
jest.mock('../src/models/FeedLike', () => global.__FEED_STORE__({ __prefix: '6e' }, { unique: ['postId', 'userId'] }));
jest.mock('../src/models/User', () => global.__FEED_STORE__({ __prefix: '6b' }));
jest.mock('../src/models/Book', () => global.__FEED_STORE__({ __prefix: '6c' }));
jest.mock('../src/models/ShelfItem', () => global.__FEED_STORE__({ __prefix: '6d', removedAt: null, bookId: null }));
jest.mock('../src/models/Follow', () => global.__FEED_STORE__({ __prefix: '60' }, { unique: ['followerId', 'followingId'] }));
jest.mock('../src/models/Review', () => ({}));
jest.mock('../src/models/Report', () => global.__FEED_STORE__({ __prefix: '61' }, { unique: ['reporterUserId', 'targetType', 'targetId'] }));

const express = require('express');
const FeedPost = require('../src/models/FeedPost');
const FeedLike = require('../src/models/FeedLike');
const User = require('../src/models/User');
const Book = require('../src/models/Book');
const ShelfItem = require('../src/models/ShelfItem');
const Follow = require('../src/models/Follow');
const Report = require('../src/models/Report');
const streakService = require('../src/services/streak.service');
const feedService = require('../src/services/feed.service');
const { errorHandler } = require('../src/middleware/error');

const A = '6b0000000000000000000001';
const B = '6b0000000000000000000002';
const C = '6b0000000000000000000003';
const D = '6b0000000000000000000004';
const BOOK = '6c0000000000000000000001';

let server;
let baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/feed', require('../src/routes/feed'));
  app.use('/api/streak', require('../src/routes/streak'));
  app.use('/api/reports', require('../src/routes/content-reports'));
  app.use(errorHandler);
  server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => {
  fs.rmSync(global.__FEED_TMP__, { recursive: true, force: true });
  server.close(done);
});

const rules = new Date('2026-12-01T00:00:00Z').toISOString();
beforeEach(() => {
  for (const m of [FeedPost, FeedLike, User, Book, ShelfItem, Follow, Report]) {m.__store.length = 0;}
  jest.clearAllMocks();
  User.__store.push(
    { _id: A, name: 'Аня', role: 'user', ugcRulesAcceptedAt: rules, blockedUsers: [] },
    { _id: B, name: 'Вера', role: 'admin', ugcRulesAcceptedAt: rules, blockedUsers: [] },
    { _id: C, name: 'Света', role: 'user', ugcRulesAcceptedAt: rules, blockedUsers: [] },
    { _id: D, name: 'Дина', role: 'user', ugcRulesAcceptedAt: null, blockedUsers: [] },
  );
  Book.__store.push({ _id: BOOK, title: 'Идиот', author: 'Достоевский', coverImageUrl: 'https://c/1.jpg', isPublished: true });
});

async function call(method, p, me, body) {
  const isForm = body instanceof FormData;
  const res = await fetch(baseUrl + p, {
    method,
    headers: { ...(me ? { 'x-test-user': me } : {}), ...(body && !isForm ? { 'content-type': 'application/json' } : {}) },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
  return { status: res.status, body: await res.json() };
}
function form(fields = {}, { preview = true, type = 'image/jpeg' } = {}) {
  const f = new FormData();
  Object.entries(fields).forEach(([k, v]) => f.append(k, v));
  f.append('photo', new Blob([Buffer.from('full-jpeg')], { type }), 'book.jpg');
  if (preview) {f.append('preview', new Blob([Buffer.from('small')], { type }), 'book-s.jpg');}
  return f;
}
const publish = (me, fields, opts) => call('POST', '/api/feed', me, form(fields, opts));

/** Пост сразу в хранилище, с нужной датой. */
function seedPost(userId, minutesAgo, extra = {}) {
  const at = new Date(Date.now() - minutesAgo * 60000).toISOString();
  const id = `6f${String(FeedPost.__store.length + 100).padStart(22, '0')}`;
  FeedPost.__store.push({
    _id: id, userId, type: 'photo', source: 'feed', photoStoragePath: `feed/${userId}/${id}.jpg`,
    previewStoragePath: null, caption: '', bookId: null, shelfItemId: null, likeCount: 0,
    reportCount: 0, isHidden: false, createdAt: at, ...extra,
  });
  return id;
}

/* ------------------------------ публикация ------------------------------ */

describe('публикация фото (H2)', () => {
  test('фото, превью, подпись и разбор — пост в ответе, файлы на диске, день серии', async () => {
    const r = await publish(A, { caption: '  Читаю вечером ', bookId: BOOK, width: '1200', height: '1600' });
    expect(r.status).toBe(201);
    const { post } = r.body.data;
    expect(post).toMatchObject({
      caption: 'Читаю вечером',
      isMine: true,
      likeCount: 0,
      likedByMe: false,
      width: 1200,
      height: 1600,
      author: { id: A, name: 'Аня', isAdmin: false },
      book: { bookId: BOOK, title: 'Идиот', author: 'Достоевский', coverUrl: 'https://c/1.jpg' },
    });
    expect(post.photoUrl).toMatch(/feed\/.+\/f\d+\.jpg/);
    expect(post.previewUrl).not.toBe(post.photoUrl);
    const doc = FeedPost.__store[0];
    expect(fs.existsSync(path.join(global.__FEED_TMP__, doc.photoStoragePath))).toBe(true);
    expect(fs.existsSync(path.join(global.__FEED_TMP__, doc.previewStoragePath))).toBe(true);
    // H7: день серии; на экране серии — полное фото поста.
    expect(streakService.recordPhoto).toHaveBeenCalledWith(A, doc.photoStoragePath, expect.any(Date));
    expect(r.body.data.newlyCounted).toBe(true);
  });

  test('без превью — превью = полное фото', async () => {
    const r = await publish(A, {}, { preview: false });
    expect(r.status).toBe(201);
    expect(r.body.data.post.previewUrl).toBe(r.body.data.post.photoUrl);
  });

  test('книга с полки: своя — название и фото полки, разбор — как из каталога', async () => {
    ShelfItem.__store.push(
      { _id: '6d0000000000000000000001', userId: A, bookId: null, customTitle: 'Моя', customAuthor: 'Я', photoStoragePath: 'shelf/a/1.jpg', removedAt: null },
      { _id: '6d0000000000000000000002', userId: A, bookId: BOOK, removedAt: null },
    );
    const own = await publish(A, { shelfItemId: '6d0000000000000000000001' });
    expect(own.body.data.post.book).toMatchObject({ bookId: null, title: 'Моя', author: 'Я', coverUrl: expect.stringContaining('shelf/a/1.jpg') });
    const cat = await publish(A, { shelfItemId: '6d0000000000000000000002' });
    expect(cat.body.data.post.book).toMatchObject({ bookId: BOOK, title: 'Идиот' });
    const foreign = await publish(C, { shelfItemId: '6d0000000000000000000001' });
    expect(foreign.status).toBe(404);
  });

  test('без правил сообщества — 403 UGC_RULES_REQUIRED, файлов нет', async () => {
    const r = await publish(D, {});
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('UGC_RULES_REQUIRED');
    expect(FeedPost.__store).toHaveLength(0);
  });

  test('бан и мьют — 403', async () => {
    User.__store.find((u) => u._id === A).isBanned = true;
    expect((await publish(A, {})).status).toBe(403);
    User.__store.find((u) => u._id === C).mutedUntil = new Date(Date.now() + 3600000).toISOString();
    const muted = await publish(C, {});
    expect(muted.status).toBe(403);
    expect(muted.body.error.message).toMatch(/ограничены/);
  });

  test('не картинка, без фото, длинная подпись — 400', async () => {
    expect((await publish(A, {}, { type: 'text/plain' })).status).toBe(400);
    expect((await call('POST', '/api/feed', A, new FormData())).status).toBe(400);
    expect((await publish(A, { caption: 'x'.repeat(501) })).status).toBe(400);
  });

  test('не больше 10 фото за сутки — 429 FEED_DAILY_LIMIT', async () => {
    for (let i = 0; i < 9; i += 1) {seedPost(A, 60 + i);}
    seedPost(A, 60 * 25); // вчерашнее не считается
    expect((await publish(A, {})).status).toBe(201);
    const r = await publish(A, {});
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('FEED_DAILY_LIMIT');
  });

  test('ошибка серии не отменяет пост', async () => {
    streakService.recordPhoto.mockRejectedValueOnce(new Error('boom'));
    const r = await publish(A, {});
    expect(r.status).toBe(201);
    expect(r.body.data.newlyCounted).toBe(false);
  });

  test('без входа — 401', async () => {
    expect((await call('GET', '/api/feed', null)).status).toBe(401);
  });
});

/* -------------------------------- лента -------------------------------- */

describe('лента (H3)', () => {
  test('новые сверху, по 20, курсор ведёт дальше без повторов', async () => {
    for (let i = 0; i < 25; i += 1) {seedPost(i % 2 ? A : C, i);}
    const p1 = await call('GET', '/api/feed', B);
    expect(p1.body.data.posts).toHaveLength(20);
    expect(p1.body.data.nextCursor).toBeTruthy();
    const p2 = await call('GET', `/api/feed?cursor=${encodeURIComponent(p1.body.data.nextCursor)}`, B);
    expect(p2.body.data.posts).toHaveLength(5);
    expect(p2.body.data.nextCursor).toBeNull();
    const ids = [...p1.body.data.posts, ...p2.body.data.posts].map((p) => p.id);
    expect(new Set(ids).size).toBe(25);
    const times = [...p1.body.data.posts, ...p2.body.data.posts].map((p) => p.createdAt);
    expect(times).toEqual(times.slice().sort().reverse());
  });

  test('неверный курсор — 400', async () => {
    expect((await call('GET', '/api/feed?cursor=abc', A)).status).toBe(400);
  });

  test('нет скрытых, заблокированных мной и меня, забаненных', async () => {
    seedPost(A, 1);
    seedPost(C, 2);
    seedPost(B, 3);
    seedPost(B, 4, { isHidden: true });
    seedPost(D, 5);
    User.__store.find((u) => u._id === D).isBanned = true;
    // B видит A и C.
    let r = await call('GET', '/api/feed', B);
    expect(r.body.data.posts.map((p) => p.author.id).sort()).toEqual([A, B, C].sort());
    // A заблокировала C: A не видит C, C не видит A.
    User.__store.find((u) => u._id === A).blockedUsers = [C];
    r = await call('GET', '/api/feed', A);
    expect(r.body.data.posts.map((p) => p.author.id)).not.toContain(C);
    r = await call('GET', '/api/feed', C);
    expect(r.body.data.posts.map((p) => p.author.id)).not.toContain(A);
    expect(r.body.data.posts.map((p) => p.author.id)).not.toContain(D);
  });

  test('лента одной участницы (профиль); заблокированная — пусто', async () => {
    seedPost(A, 1);
    seedPost(C, 2);
    seedPost(A, 3);
    let r = await call('GET', `/api/feed?userId=${A}`, B);
    expect(r.body.data.posts).toHaveLength(2);
    expect(r.body.data.posts.every((p) => p.author.id === A)).toBe(true);
    User.__store.find((u) => u._id === A).blockedUsers = [B];
    r = await call('GET', `/api/feed?userId=${A}`, B);
    expect(r.body.data.posts).toHaveLength(0);
  });
});

describe('истории (H3)', () => {
  test('за 24 часа, по людям: мои, мои подписки, остальные; фото от старых к новым', async () => {
    seedPost(C, 10);
    const old = seedPost(A, 120);
    const fresh = seedPost(A, 5);
    seedPost(B, 30);
    seedPost(B, 60 * 25); // старше суток — не история
    // 19.12.2026: я (C) подписана на A; B подписана на меня — это не в счёт.
    Follow.__store.push({ _id: '600000000000000000000001', followerId: C, followingId: A });
    Follow.__store.push({ _id: '600000000000000000000002', followerId: B, followingId: C });
    // D — моя подписка, но её фото старше суток.
    Follow.__store.push({ _id: '600000000000000000000003', followerId: C, followingId: D });
    seedPost(D, 60 * 30);

    const r = await call('GET', '/api/feed/stories', C);
    const groups = r.body.data.stories;
    expect(groups.map((g) => g.author.id)).toEqual([C, A, B]);
    expect(groups[0].isMe).toBe(true);
    expect(groups[1].isFollowing).toBe(true);
    expect(groups[2].isFollowing).toBe(false);
    expect(groups[1].posts.map((p) => p.id)).toEqual([old, fresh]);
    expect(groups[2].posts).toHaveLength(1);
  });

  test('без заблокированных и скрытых', async () => {
    seedPost(A, 5);
    seedPost(B, 6, { isHidden: true });
    User.__store.find((u) => u._id === C).blockedUsers = [A];
    const r = await call('GET', '/api/feed/stories', C);
    expect(r.body.data.stories).toEqual([]);
  });
});

/* -------------------------------- лайки -------------------------------- */

describe('лайки и реакции (H8)', () => {
  test('поставить, снять; счётчик и likedByMe', async () => {
    const id = seedPost(A, 1);
    let r = await call('POST', `/api/feed/${id}/like`, B);
    expect(r.body.data).toEqual({ liked: true, likeCount: 1, myReaction: '❤️', reactions: [{ emoji: '❤️', count: 1 }] });
    await call('POST', `/api/feed/${id}/like`, C);
    let feed = await call('GET', '/api/feed', B);
    expect(feed.body.data.posts[0]).toMatchObject({ likeCount: 2, likedByMe: true });
    r = await call('POST', `/api/feed/${id}/like`, B);
    expect(r.body.data).toEqual({ liked: false, likeCount: 1, myReaction: null, reactions: [{ emoji: '❤️', count: 1 }] });
    feed = await call('GET', '/api/feed', B);
    expect(feed.body.data.posts[0]).toMatchObject({ likeCount: 1, likedByMe: false });
  });

  test('реакции смайлами: поставить, сменить, снять, порядок набора чата', async () => {
    const id = seedPost(A, 1);
    let r = await call('POST', `/api/feed/${id}/like`, B, { emoji: '🔥' });
    expect(r.body.data).toMatchObject({ liked: true, likeCount: 1, myReaction: '🔥' });
    await call('POST', `/api/feed/${id}/like`, C, { emoji: '❤️' });
    // Другой смайл заменяет прежний: счётчик тот же, реакция одна.
    r = await call('POST', `/api/feed/${id}/like`, B, { emoji: '👍' });
    expect(r.body.data).toEqual({
      liked: true, likeCount: 2, myReaction: '👍',
      reactions: [{ emoji: '❤️', count: 1 }, { emoji: '👍', count: 1 }],
    });
    expect(FeedLike.__store.filter((l) => l.postId === id)).toHaveLength(2);
    const feed = await call('GET', '/api/feed', C);
    expect(feed.body.data.posts[0]).toMatchObject({
      likeCount: 2, likedByMe: true, myReaction: '❤️',
      reactions: [{ emoji: '❤️', count: 1 }, { emoji: '👍', count: 1 }],
    });
    // Тот же смайл ещё раз — снять.
    r = await call('POST', `/api/feed/${id}/like`, B, { emoji: '👍' });
    expect(r.body.data).toMatchObject({ liked: false, likeCount: 1, myReaction: null });
    // Чужой смайл — 400.
    expect((await call('POST', `/api/feed/${id}/like`, B, { emoji: '💩' })).status).toBe(400);
  });

  test('старый лайк без emoji считается ❤️', async () => {
    const id = seedPost(A, 1);
    FeedLike.__store.push({ _id: '6e0000000000000000000099', postId: id, userId: B });
    FeedPost.__store.find((p) => p._id === id).likeCount = 1;
    const feed = await call('GET', '/api/feed', B);
    expect(feed.body.data.posts[0]).toMatchObject({ myReaction: '❤️', reactions: [{ emoji: '❤️', count: 1 }] });
    const r = await call('POST', `/api/feed/${id}/like`, B);
    expect(r.body.data).toMatchObject({ liked: false, likeCount: 0, reactions: [] });
  });

  test('скрытый пост и пост заблокированной — 404', async () => {
    const hidden = seedPost(A, 1, { isHidden: true });
    expect((await call('POST', `/api/feed/${hidden}/like`, B)).status).toBe(404);
    const id = seedPost(A, 2);
    User.__store.find((u) => u._id === A).blockedUsers = [B];
    expect((await call('POST', `/api/feed/${id}/like`, B)).status).toBe(404);
    expect((await call('POST', '/api/feed/zzz/like', B)).status).toBe(404);
  });
});

/* -------------------------- удаление, жалоба, скрытие -------------------------- */

describe('удаление, жалоба, скрытие', () => {
  test('своё фото удаляется с файлами, лайками и фото дня серии; чужое — 404', async () => {
    const r = await publish(A, {});
    const id = r.body.data.post.id;
    const doc = clone(FeedPost.__store[0]);
    await call('POST', `/api/feed/${id}/like`, B);
    expect((await call('DELETE', `/api/feed/${id}`, C)).status).toBe(404);
    const del = await call('DELETE', `/api/feed/${id}`, A);
    expect(del.body.data).toEqual({ deleted: true, id });
    expect(FeedPost.__store).toHaveLength(0);
    expect(FeedLike.__store).toHaveLength(0);
    expect(fs.existsSync(path.join(global.__FEED_TMP__, doc.photoStoragePath))).toBe(false);
    expect(fs.existsSync(path.join(global.__FEED_TMP__, doc.previewStoragePath))).toBe(false);
    expect(streakService.forgetDayPhoto).toHaveBeenCalledWith(A, [doc.previewStoragePath, doc.photoStoragePath]);
  });

  test('жалоба на фото: +1 к reportCount, повтор не считается, на своё — 400', async () => {
    const id = seedPost(A, 1);
    const body = { targetType: 'feed_post', targetId: id, reason: 'spam' };
    expect((await call('POST', '/api/reports', B, body)).status).toBe(200);
    const dup = await call('POST', '/api/reports', B, body);
    expect(dup.body.data.duplicate).toBe(true);
    expect(FeedPost.__store[0].reportCount).toBe(1);
    expect((await call('POST', '/api/reports', A, body)).status).toBe(400);
    expect((await call('POST', '/api/reports', B, { ...body, targetId: '6f0000000000000000009999' })).status).toBe(404);
  });

  test('Анна скрыла — пост пропал из ленты и историй', async () => {
    const id = seedPost(A, 1);
    const hidden = await feedService.hidePost(id);
    expect(hidden.isHidden).toBe(true);
    expect((await call('GET', '/api/feed', C)).body.data.posts).toHaveLength(0);
    expect((await call('GET', '/api/feed/stories', C)).body.data.stories).toHaveLength(0);
    expect(await feedService.hidePost('nope')).toBeNull();
  });
});

describe('удаление аккаунта (A4)', () => {
  test('посты, файлы и лайки участницы; её лайки уменьшают чужие счётчики', async () => {
    await publish(A, {});
    const mine = FeedPost.__store[0]._id;
    const other = seedPost(C, 1);
    await call('POST', `/api/feed/${mine}/like`, B);
    await call('POST', `/api/feed/${other}/like`, A);
    await call('POST', `/api/feed/${other}/like`, B);
    expect(FeedPost.__store.find((p) => p._id === other).likeCount).toBe(2);

    await feedService.deleteUserFeed(A);
    expect(FeedPost.__store.map((p) => p._id)).toEqual([other]);
    expect(FeedPost.__store[0].likeCount).toBe(1);
    expect(FeedLike.__store.every((l) => l.userId !== A && l.postId !== mine)).toBe(true);
    expect(fs.existsSync(path.join(global.__FEED_TMP__, 'feed', A))).toBe(false);
  });
});

describe('фото дня с экрана серии (I7 + H7)', () => {
  test('POST /api/streak/photo публикует в ленту (source streak) и отдаёт серию', async () => {
    const r = await call('POST', '/api/streak/photo', A, form());
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ newlyCounted: true, streak: { current: 1 } });
    expect(r.body.data.post.isMine).toBe(true);
    expect(FeedPost.__store[0].source).toBe('streak');
    const feed = await call('GET', '/api/feed', C);
    expect(feed.body.data.posts).toHaveLength(1);
  });

  test('фото дня тоже только после правил сообщества', async () => {
    const r = await call('POST', '/api/streak/photo', D, form());
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('UGC_RULES_REQUIRED');
  });

  test('без фото — 400', async () => {
    expect((await call('POST', '/api/streak/photo', A, new FormData())).status).toBe(400);
  });
});
