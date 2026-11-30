/**
 * Профиль участницы (UPDATES-PLAN F5) и публичные цитаты (F4), 30.11.2026.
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
  return M;
});
jest.mock('../src/models/Quote', () => ({
  find: jest.fn(),
  findOneAndUpdate: jest.fn(),
  countDocuments: jest.fn(),
  create: jest.fn(),
}));
jest.mock('../src/services/ai.service', () => ({ analyzeQuoteInBackground: jest.fn() }));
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
