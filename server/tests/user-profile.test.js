/**
 * Профиль участницы (UPDATES-PLAN F5) и публичные цитаты (F4), 30.11.2026.
 * 10.12.2026 (G2, I): в профиле полка, число прочитанных и серия на сейчас.
 * 19.12.2026: подписки вместо друзей — счётчики, «я подписана / она на меня»,
 * для 1.0.7 «друзья» = взаимные подписки. Правила подписок — follows.test.js.
 */
jest.mock('../src/config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/models/User', () => ({ findById: jest.fn(), find: jest.fn(), updateOne: jest.fn() }));
jest.mock('../src/models/Report', () => ({ create: jest.fn() }));
jest.mock('../src/services/follow.service', () => ({
  counts: jest.fn(),
  relation: jest.fn(),
  mutualIds: jest.fn(),
  followersPreview: jest.fn(),
  breakBetween: jest.fn(),
}));
jest.mock('../src/models/Book', () => ({ find: jest.fn() }));
jest.mock('../src/models/Quote', () => ({
  find: jest.fn(),
  findOneAndUpdate: jest.fn(),
  countDocuments: jest.fn(),
  create: jest.fn(),
}));
jest.mock('../src/services/ai.service', () => ({ analyzeQuoteInBackground: jest.fn() }));
jest.mock('../src/services/shelf.service', () => ({ listShelf: jest.fn() }));
jest.mock('../src/middleware/auth', () => ({
  requireAuth: (req, _res, next) => {
    req.user = { userId: req.headers['x-test-user'] };
    next();
  },
}));

const express = require('express');
const User = require('../src/models/User');
const follows = require('../src/services/follow.service');
const Quote = require('../src/models/Quote');
const Book = require('../src/models/Book');
const { listShelf } = require('../src/services/shelf.service');
const usersRoutes = require('../src/routes/users');
const quotesRoutes = require('../src/routes/quotes');
const { errorHandler } = require('../src/middleware/error');

const A = '64a000000000000000000001';
const B = '64a000000000000000000002';

function chain(value) {
  const q = { then: (res, rej) => Promise.resolve(value).then(res, rej) };
  ['select', 'lean', 'sort', 'limit'].forEach((m) => { q[m] = jest.fn(() => q); });
  return q;
}

let server;
let baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/users', usersRoutes);
  app.use('/api/quotes', quotesRoutes);
  app.use(errorHandler);
  server = app.listen(0, () => {
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    done();
  });
});
afterAll((done) => {
  server.close(done);
});

const users = {};
beforeEach(() => {
  jest.clearAllMocks();
  users[A] = { _id: A, name: 'Аня', blockedUsers: [] };
  users[B] = { _id: B, name: 'Вера', avatarUrl: 'https://x/a.jpg', bio: 'Люблю Толстого', role: 'user', blockedUsers: [] };
  User.findById.mockImplementation((id) => chain(users[String(id)] || null));
  follows.counts.mockResolvedValue({ followersCount: 3, followingCount: 5 });
  follows.relation.mockResolvedValue({ iFollow: false, followsMe: false, myFollowId: null, theirFollowId: null });
  follows.mutualIds.mockResolvedValue(['x1', 'x2']);
  follows.followersPreview.mockResolvedValue([]);
  follows.breakBetween.mockResolvedValue(0);
  Quote.find.mockImplementation(() => chain([
    { _id: 'q1', text: 'Все счастливые семьи…', author: 'Толстой', bookTitle: 'Анна Каренина', bookId: null, createdAt: new Date('2026-11-01') },
  ]));
  User.find.mockImplementation(() => chain([]));
  Book.find.mockImplementation(() => chain([]));
  listShelf.mockResolvedValue([]);
});

async function call(method, path, me, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-test-user': me },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

test('профиль: имя, о себе, подписчицы и подписки, только публичные цитаты, не подписаны', async () => {
  const r = await call('GET', `/api/users/${B}/profile`, A);
  expect(r.status).toBe(200);
  const p = r.body.data.profile;
  expect(p).toMatchObject({
    id: B, name: 'Вера', bio: 'Люблю Толстого', isMe: false, isAdmin: false,
    followersCount: 3, followingCount: 5, iFollow: false, followsMe: false,
  });
  expect(follows.counts).toHaveBeenCalledWith(B);
  expect(follows.relation).toHaveBeenCalledWith(A, B);
  // Для 1.0.7: «друзья» = взаимные подписки.
  expect(p.friendsCount).toBe(2);
  expect(p.friendship).toEqual({ status: 'none', requestId: null });
  expect(p.quotes).toEqual([expect.objectContaining({ id: 'q1', text: 'Все счастливые семьи…' })]);
  expect(Quote.find).toHaveBeenCalledWith({ userId: B, isPublic: true });
  expect(p.quotes[0].aiAnalysis).toBeUndefined();
});

test('подписки между нами и статус «дружбы» для 1.0.7', async () => {
  const rel = (iFollow, followsMe) => follows.relation.mockResolvedValueOnce({
    iFollow, followsMe, myFollowId: iFollow ? 'm1' : null, theirFollowId: followsMe ? 't1' : null,
  });
  const get = async () => (await call('GET', `/api/users/${B}/profile`, A)).body.data.profile;
  rel(true, false);
  let p = await get();
  expect(p).toMatchObject({ iFollow: true, followsMe: false });
  expect(p.friendship).toEqual({ status: 'outgoing', requestId: 'm1' });
  rel(false, true);
  p = await get();
  expect(p).toMatchObject({ iFollow: false, followsMe: true });
  expect(p.friendship).toEqual({ status: 'incoming', requestId: 't1' });
  rel(true, true);
  p = await get();
  expect(p).toMatchObject({ iFollow: true, followsMe: true });
  expect(p.friendship.status).toBe('friends');
});

test('свой профиль: isMe, статус me', async () => {
  const p = (await call('GET', `/api/users/${A}/profile`, A)).body.data.profile;
  expect(p.isMe).toBe(true);
  expect(p.friendship.status).toBe('me');
  expect(p).toMatchObject({ iFollow: false, followsMe: false });
  expect(follows.relation).not.toHaveBeenCalled();
});

test('блокировка в любую сторону, удалённый и служебный аккаунт → 404', async () => {
  users[B].blockedUsers = [A];
  expect((await call('GET', `/api/users/${B}/profile`, A)).status).toBe(404);
  users[B].blockedUsers = [];
  users[A].blockedUsers = [B];
  expect((await call('GET', `/api/users/${B}/profile`, A)).status).toBe(404);
  users[A].blockedUsers = [];
  users[B].isDeleted = true;
  expect((await call('GET', `/api/users/${B}/profile`, A)).status).toBe(404);
  users[B].isDeleted = false;
  users[B].staffOnly = true;
  expect((await call('GET', `/api/users/${B}/profile`, A)).status).toBe(404);
});

test('PATCH цитаты: только своя, isPublic обязателен', async () => {
  Quote.findOneAndUpdate.mockImplementation(() => chain({ _id: 'q1', isPublic: true }));
  const ok = await call('PATCH', '/api/quotes/64a0000000000000000000aa', A, { isPublic: true });
  expect(ok.status).toBe(200);
  expect(Quote.findOneAndUpdate).toHaveBeenCalledWith(
    { _id: '64a0000000000000000000aa', userId: A },
    { $set: { isPublic: true } },
    { new: true }
  );
  Quote.findOneAndUpdate.mockImplementation(() => chain(null));
  expect((await call('PATCH', '/api/quotes/64a0000000000000000000aa', B, { isPublic: true })).status).toBe(404);
  expect((await call('PATCH', '/api/quotes/64a0000000000000000000aa', A, {})).status).toBe(400);
});

test('19.12: превью подписчиц — из сервиса подписок, без подписчиц не запрашивается', async () => {
  const preview = [{ id: 'c1', name: 'С фото', avatarUrl: 'https://x/p.jpg' }];
  follows.followersPreview.mockResolvedValue(preview);
  let p = (await call('GET', `/api/users/${B}/profile`, A)).body.data.profile;
  expect(p.followersPreview).toEqual(preview);
  expect(p.friendsPreview).toEqual(preview);
  expect(follows.followersPreview).toHaveBeenCalledWith(B, expect.any(Set), A);
  follows.followersPreview.mockClear();
  follows.counts.mockResolvedValue({ followersCount: 0, followingCount: 2 });
  p = (await call('GET', `/api/users/${B}/profile`, A)).body.data.profile;
  expect(p.followersPreview).toEqual([]);
  expect(follows.followersPreview).not.toHaveBeenCalled();
});

test('19.12: блокировка снимает подписки в обе стороны', async () => {
  User.findById.mockImplementation((id) => chain(users[String(id)] ? { ...users[String(id)], role: 'user' } : null));
  User.updateOne.mockResolvedValue({});
  const r = await call('POST', `/api/users/${B}/block`, A);
  expect(r.status).toBe(200);
  expect(follows.breakBetween).toHaveBeenCalledWith(A, B, null);
});

test('05.12: joinedAt и clubSince (первый месяц клуба), у автора клуба clubSince нет', async () => {
  users[B].createdAt = new Date('2026-10-03T10:00:00Z');
  users[B].clubMonthsEntitled = ['2026-11', '2026-7', '2026-12', 'мусор'];
  let p = (await call('GET', `/api/users/${B}/profile`, A)).body.data.profile;
  expect(p.joinedAt).toBe('2026-10-03T10:00:00.000Z');
  expect(p.clubSince).toBe('2026-07');
  users[B].clubMonthsEntitled = [];
  p = (await call('GET', `/api/users/${B}/profile`, A)).body.data.profile;
  expect(p.clubSince).toBeNull();
  users[B].clubMonthsEntitled = ['2026-7'];
  users[B].role = 'admin';
  p = (await call('GET', `/api/users/${B}/profile`, A)).body.data.profile;
  expect(p.clubSince).toBeNull();
});

test('05.12: обложка у цитаты из каталога, у остальных null', async () => {
  const bookId = '64a0000000000000000000b1';
  Quote.find.mockImplementation(() => chain([
    { _id: 'q1', text: 'Из разбора', bookId, createdAt: new Date() },
    { _id: 'q2', text: 'Своя книга', bookId: null, createdAt: new Date() },
  ]));
  Book.find.mockImplementation(() => chain([
    { _id: bookId, coverImageUrl: 'asset://book-covers/anna.png', coverGradientColors: ['#111', '#222'], coverLabel: 'АК' },
  ]));
  const p = (await call('GET', `/api/users/${B}/profile`, A)).body.data.profile;
  expect(p.quotes[0].cover).toEqual({ imageUrl: 'asset://book-covers/anna.png', gradientColors: ['#111', '#222'], label: 'АК' });
  expect(p.quotes[1].cover).toBeNull();
  expect(Book.find).toHaveBeenCalledWith({ _id: { $in: [bookId] } });
});

test('05.12: город в профиле только при showCity', async () => {
  users[B].city = 'Тбилиси';
  let p = (await call('GET', `/api/users/${B}/profile`, A)).body.data.profile;
  expect(p.city).toBeNull();
  users[B].showCity = true;
  p = (await call('GET', `/api/users/${B}/profile`, A)).body.data.profile;
  expect(p.city).toBe('Тбилиси');
});

test('10.12: полка, число «Прочитала» и серия в профиле', async () => {
  const shelf = [
    { id: 's1', status: 'read', title: 'Анна Каренина' },
    { id: 's2', status: 'reading', title: 'Игрок' },
    { id: 's3', status: 'read', title: 'Идиот' },
  ];
  listShelf.mockResolvedValue(shelf);
  const p = (await call('GET', `/api/users/${B}/profile`, A)).body.data.profile;
  expect(listShelf).toHaveBeenCalledWith(B);
  expect(p.shelf).toEqual(shelf);
  expect(p.readCount).toBe(2);
  expect(p.streakCurrent).toBe(0);
});

test('10.12: серия на сейчас — пропуск без заморозок обнуляет, даже если ночной пересчёт не прошёл', async () => {
  const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Europe/Moscow' });
  Object.assign(users[B], { streakCurrent: 5, streakBest: 9, streakFreezes: 0, streakLastDate: day(-1) });
  expect((await call('GET', `/api/users/${B}/profile`, A)).body.data.profile.streakCurrent).toBe(5);
  Object.assign(users[B], { streakLastDate: day(-3) });
  expect((await call('GET', `/api/users/${B}/profile`, A)).body.data.profile.streakCurrent).toBe(0);
  // Две заморозки закрывают два пропущенных дня — серия держится.
  Object.assign(users[B], { streakFreezes: 2 });
  expect((await call('GET', `/api/users/${B}/profile`, A)).body.data.profile.streakCurrent).toBe(5);
});
