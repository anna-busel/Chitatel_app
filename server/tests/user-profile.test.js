/**
 * Профиль участницы (UPDATES-PLAN F5) и публичные цитаты (F4), 30.11.2026.
 * 10.12.2026 (G2, I): в профиле полка, число прочитанных и серия на сейчас.
 */
jest.mock('../src/config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/models/User', () => ({ findById: jest.fn(), find: jest.fn(), updateOne: jest.fn() }));
jest.mock('../src/models/Report', () => ({ create: jest.fn() }));
jest.mock('../src/models/Friendship', () => {
  const M = jest.fn();
  M.pairKeyOf = (a, b) => [String(a), String(b)].sort().join(':');
  M.findOne = jest.fn();
  M.countDocuments = jest.fn();
  M.deleteOne = jest.fn();
  M.find = jest.fn();
  return M;
});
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
const Friendship = require('../src/models/Friendship');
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
  Friendship.countDocuments.mockResolvedValue(3);
  Friendship.findOne.mockImplementation(() => chain(null));
  Quote.find.mockImplementation(() => chain([
    { _id: 'q1', text: 'Все счастливые семьи…', author: 'Толстой', bookTitle: 'Анна Каренина', bookId: null, createdAt: new Date('2026-11-01') },
  ]));
  Friendship.find.mockImplementation(() => chain([]));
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

test('профиль: имя, о себе, друзья, только публичные цитаты, статус дружбы none', async () => {
  const r = await call('GET', `/api/users/${B}/profile`, A);
  expect(r.status).toBe(200);
  const p = r.body.data.profile;
  expect(p).toMatchObject({ id: B, name: 'Вера', bio: 'Люблю Толстого', friendsCount: 3, isMe: false, isAdmin: false });
  expect(p.friendship).toEqual({ status: 'none', requestId: null });
  expect(p.quotes).toEqual([expect.objectContaining({ id: 'q1', text: 'Все счастливые семьи…' })]);
  expect(Quote.find).toHaveBeenCalledWith({ userId: B, isPublic: true });
  expect(p.quotes[0].aiAnalysis).toBeUndefined();
});

test('статус дружбы: моя заявка → outgoing, её заявка → incoming, друзья → friends', async () => {
  Friendship.findOne.mockImplementationOnce(() => chain({ _id: 'f1', requesterId: A, addresseeId: B, status: 'pending' }));
  expect((await call('GET', `/api/users/${B}/profile`, A)).body.data.profile.friendship).toEqual({ status: 'outgoing', requestId: 'f1' });
  Friendship.findOne.mockImplementationOnce(() => chain({ _id: 'f2', requesterId: B, addresseeId: A, status: 'pending' }));
  expect((await call('GET', `/api/users/${B}/profile`, A)).body.data.profile.friendship).toEqual({ status: 'incoming', requestId: 'f2' });
  Friendship.findOne.mockImplementationOnce(() => chain({ _id: 'f3', requesterId: B, addresseeId: A, status: 'accepted' }));
  expect((await call('GET', `/api/users/${B}/profile`, A)).body.data.profile.friendship.status).toBe('friends');
});

test('свой профиль: isMe, статус me', async () => {
  const p = (await call('GET', `/api/users/${A}/profile`, A)).body.data.profile;
  expect(p.isMe).toBe(true);
  expect(p.friendship.status).toBe('me');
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

test('05.12: friendsPreview — с фото первыми, до 3, без заблокированных, служебных и удалённых', async () => {
  const ids = ['64a0000000000000000000c1', '64a0000000000000000000c2', '64a0000000000000000000c3',
    '64a0000000000000000000c4', '64a0000000000000000000c5', '64a0000000000000000000c6'];
  Friendship.find.mockImplementation(() => chain(ids.map((id, i) => (
    i % 2 ? { requesterId: B, addresseeId: id } : { requesterId: id, addresseeId: B }))));
  users[A].blockedUsers = [ids[3]];
  User.find.mockImplementation(() => chain([
    { _id: ids[0], name: 'Без фото 1' },
    { _id: ids[1], name: 'Служебная', avatarUrl: 'https://x/s.jpg', staffOnly: true },
    { _id: ids[2], name: 'С фото', avatarUrl: 'https://x/p.jpg' },
    { _id: ids[3], name: 'Заблокирована мной', avatarUrl: 'https://x/b.jpg' },
    { _id: ids[4], name: 'Без фото 2' },
    { _id: ids[5], name: 'Блокирует меня', avatarUrl: 'https://x/m.jpg', blockedUsers: [A] },
  ]));
  const p = (await call('GET', `/api/users/${B}/profile`, A)).body.data.profile;
  expect(p.friendsPreview.map((f) => f.name)).toEqual(['С фото', 'Без фото 1', 'Без фото 2']);
  expect(p.friendsPreview[0]).toEqual({ id: ids[2], name: 'С фото', avatarUrl: 'https://x/p.jpg' });
});

test('05.12: без друзей превью не запрашивается', async () => {
  Friendship.countDocuments.mockResolvedValue(0);
  const p = (await call('GET', `/api/users/${B}/profile`, A)).body.data.profile;
  expect(p.friendsPreview).toEqual([]);
  expect(Friendship.find).not.toHaveBeenCalled();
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
