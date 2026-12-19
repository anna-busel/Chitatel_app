/**
 * Старый раздел «Друзья» (/api/friends) для приложения 1.0.7 — с 19.12.2026
 * работает поверх подписок: друзья = взаимные подписки, заявка = подписка,
 * принять = подписаться в ответ, отклонить = убрать подписчицу, удалить из
 * друзей = снять подписки в обе стороны. Сами подписки — follows.test.js.
 *
 * БД не нужна: User и Follow — хранилища в памяти (helpers/mem-store.js).
 */
jest.mock('../src/config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/services/push.service', () => ({ sendToUser: jest.fn(() => Promise.resolve(true)) }));
jest.mock('../src/middleware/auth', () => ({
  requireAuth: (req, _res, next) => {
    req.user = { userId: req.headers['x-test-user'] };
    next();
  },
}));

jest.mock('../src/models/User', () => require('./helpers/mem-store')());
jest.mock('../src/models/Follow', () => require('./helpers/mem-store')(['followerId', 'followingId']));

const express = require('express');
const User = require('../src/models/User');
const Follow = require('../src/models/Follow');
const follows = require('../src/services/follow.service');
const routes = require('../src/routes/follows');
const friendsRoutes = require('../src/routes/friends');
const { errorHandler } = require('../src/middleware/error');

const A = '64a000000000000000000001';
const B = '64a000000000000000000002';
const C = '64a000000000000000000003';

const emitted = [];
const fakeIo = { to: (room) => ({ emit: (event) => emitted.push(`${room} ${event}`) }) };

let server;
let baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.set('io', fakeIo);
  app.use('/api/follows', routes);
  app.use('/api/friends', friendsRoutes);
  app.use(errorHandler);
  server = app.listen(0, () => {
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    done();
  });
});
afterAll((done) => { server.close(done); });

beforeEach(() => {
  jest.clearAllMocks();
  emitted.length = 0;
  follows._notifiedAt.clear();
  User.__store.length = 0;
  Follow.__store.length = 0;
  User.__store.push(
    { _id: A, name: 'Аня', blockedUsers: [] },
    { _id: B, name: 'Вера', avatarUrl: 'https://x/b.jpg', blockedUsers: [] },
    { _id: C, name: 'Катя', blockedUsers: [] },
  );
});

async function call(method, path, me, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-test-user': me },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}
const followed = (a, b) => Follow.__store.some((f) => f.followerId === a && f.followingId === b);

describe('старый раздел «Друзья» (1.0.7) поверх подписок', () => {
  test('заявка = подписка; встречная — сразу друзья', async () => {
    let r = await call('POST', '/api/friends/requests', A, { userId: B });
    expect(r.body.data.status).toBe('pending');
    expect(followed(A, B)).toBe(true);
    r = await call('POST', '/api/friends/requests', B, { userId: A });
    expect(r.body.data).toEqual({ status: 'accepted' });
    r = await call('GET', '/api/friends', A);
    expect(r.body.data).toEqual({ friends: [{ id: B, name: 'Вера', avatarUrl: 'https://x/b.jpg' }], count: 1 });
  });

  test('«заявки» = подписчицы без ответной подписки; принять = подписаться в ответ', async () => {
    await call('POST', '/api/follows', C, { userId: A });
    await call('POST', '/api/follows', B, { userId: A });
    await call('POST', '/api/follows', A, { userId: B });
    let r = await call('GET', '/api/friends/requests', A);
    expect(r.body.data.requests.map((x) => x.from.id)).toEqual([C]);
    const id = r.body.data.requests[0].id;
    r = await call('POST', `/api/friends/requests/${id}/accept`, A);
    expect(r.body.data).toEqual({ status: 'accepted', userId: C });
    expect(followed(A, C)).toBe(true);
    expect((await call('GET', '/api/friends/requests', A)).body.data.requests).toEqual([]);
  });

  test('отклонить = убрать подписчицу; чужую «заявку» не тронуть', async () => {
    await call('POST', '/api/follows', C, { userId: A });
    const id = Follow.__store[0]._id;
    expect((await call('POST', `/api/friends/requests/${id}/decline`, B)).status).toBe(404);
    const r = await call('POST', `/api/friends/requests/${id}/decline`, A);
    expect(r.body.data).toEqual({ status: 'none', userId: C });
    expect(followed(C, A)).toBe(false);
  });

  test('удалить из друзей = снять подписки в обе стороны', async () => {
    await call('POST', '/api/follows', A, { userId: B });
    await call('POST', '/api/follows', B, { userId: A });
    await call('DELETE', `/api/friends/${B}`, A);
    expect(Follow.__store).toHaveLength(0);
  });
});
