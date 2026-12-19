/**
 * Подписки, как в Instagram (19.12.2026, вместо взаимных друзей F2):
 * подписаться без согласия, отписаться, убрать подписчицу, блокировка,
 * лимит, уведомление new_follower не чаще раза в сутки на пару, списки
 * подписчиц и подписок с пометками, превью, взаимные, перенос друзей.
 *
 * БД не нужна: User и Follow — хранилища в памяти (helpers/mem-store.js).
 * Старый раздел «Друзья» для 1.0.7 — friends.test.js.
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
const push = require('../src/services/push.service');
const follows = require('../src/services/follow.service');
const routes = require('../src/routes/follows');
const { followsOf, followerText } = require('../src/scripts/friends-to-follows');
const { errorHandler } = require('../src/middleware/error');

const A = '64a000000000000000000001';
const B = '64a000000000000000000002';
const C = '64a000000000000000000003';
const D = '64a000000000000000000004';
const tick = () => new Promise((r) => setImmediate(r));

const emitted = [];
const fakeIo = { to: (room) => ({ emit: (event) => emitted.push(`${room} ${event}`) }) };

let server;
let baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.set('io', fakeIo);
  app.use('/api/follows', routes);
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
    { _id: D, name: 'Даша', avatarUrl: 'https://x/d.jpg', blockedUsers: [] },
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
const user = (id) => User.__store.find((u) => u._id === id);
const followed = (a, b) => Follow.__store.some((f) => f.followerId === a && f.followingId === b);

describe('подписаться и отписаться', () => {
  test('подписка без согласия: запись, пуш new_follower Вере, событие обеим', async () => {
    const r = await call('POST', '/api/follows', A, { userId: B });
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual({ userId: B, iFollow: true, followsMe: false });
    expect(followed(A, B)).toBe(true);
    await tick();
    expect(push.sendToUser).toHaveBeenCalledWith(B, {
      title: 'Новая подписчица',
      body: 'Аня подписалась на вас',
      data: { type: 'new_follower', userId: A },
    }, 'friends');
    expect(emitted).toEqual([`user:${A} friends:changed`, `user:${B} friends:changed`]);
  });

  test('повторная подписка ничего не меняет и не шлёт второй пуш', async () => {
    await call('POST', '/api/follows', A, { userId: B });
    await call('POST', '/api/follows', A, { userId: B });
    await tick();
    expect(Follow.__store).toHaveLength(1);
    expect(push.sendToUser).toHaveBeenCalledTimes(1);
  });

  test('подписалась — отписалась — подписалась: пуш один раз за сутки', async () => {
    await call('POST', '/api/follows', A, { userId: B });
    await call('DELETE', `/api/follows/${B}`, A);
    expect(followed(A, B)).toBe(false);
    await call('POST', '/api/follows', A, { userId: B });
    await tick();
    expect(followed(A, B)).toBe(true);
    expect(push.sendToUser).toHaveBeenCalledTimes(1);
  });

  test('взаимно: Вера подписывается в ответ — followsMe у обеих', async () => {
    await call('POST', '/api/follows', A, { userId: B });
    const r = await call('POST', '/api/follows', B, { userId: A });
    expect(r.body.data).toEqual({ userId: A, iFollow: true, followsMe: true });
  });

  test('себя нельзя; неверный id — 400; нет такой — 404', async () => {
    expect((await call('POST', '/api/follows', A, { userId: A })).status).toBe(400);
    expect((await call('POST', '/api/follows', A, { userId: 'x' })).status).toBe(400);
    expect((await call('POST', '/api/follows', A, { userId: '64a0000000000000000000ff' })).status).toBe(404);
  });

  test('блокировка в любую сторону, удалённая, забаненная, служебная — 404, записи нет', async () => {
    user(B).blockedUsers = [A];
    expect((await call('POST', '/api/follows', A, { userId: B })).status).toBe(404);
    user(B).blockedUsers = [];
    user(A).blockedUsers = [B];
    expect((await call('POST', '/api/follows', A, { userId: B })).status).toBe(404);
    user(A).blockedUsers = [];
    for (const flag of ['isDeleted', 'isBanned', 'staffOnly']) {
      user(B)[flag] = true;
      expect((await call('POST', '/api/follows', A, { userId: B })).status).toBe(404);
      user(B)[flag] = false;
    }
    expect(Follow.__store).toHaveLength(0);
  });

  test('не больше 200 новых подписок в сутки', async () => {
    for (let i = 0; i < follows.DAILY_LIMIT; i += 1) {
      Follow.__store.push({ _id: `x${i}`, followerId: A, followingId: `z${i}`, createdAt: new Date().toISOString() });
    }
    expect((await call('POST', '/api/follows', A, { userId: B })).status).toBe(429);
  });

  test('убрать подписчицу: её подписка на меня удаляется, моя на неё — нет', async () => {
    await call('POST', '/api/follows', B, { userId: A });
    await call('POST', '/api/follows', A, { userId: B });
    const r = await call('DELETE', `/api/follows/followers/${B}`, A);
    expect(r.body.data).toEqual({ userId: B, iFollow: true, followsMe: false });
    expect(followed(B, A)).toBe(false);
    expect(followed(A, B)).toBe(true);
  });

  test('breakBetween (блокировка) снимает подписки в обе стороны', async () => {
    await call('POST', '/api/follows', A, { userId: B });
    await call('POST', '/api/follows', B, { userId: A });
    await call('POST', '/api/follows', A, { userId: C });
    emitted.length = 0;
    expect(await follows.breakBetween(A, B, fakeIo)).toBe(2);
    expect(Follow.__store).toEqual([expect.objectContaining({ followerId: A, followingId: C })]);
    expect(emitted).toEqual([`user:${A} friends:changed`, `user:${B} friends:changed`]);
  });

  test('удаление аккаунта: все подписки человека и на него', async () => {
    await call('POST', '/api/follows', A, { userId: B });
    await call('POST', '/api/follows', C, { userId: A });
    await call('POST', '/api/follows', C, { userId: B });
    await follows.deleteAllFor(A);
    expect(Follow.__store).toEqual([expect.objectContaining({ followerId: C, followingId: B })]);
  });
});

describe('списки, счётчики, превью', () => {
  test('подписчицы Веры: новые сверху, с пометками для меня, без скрытых и заблокированных', async () => {
    await call('POST', '/api/follows', C, { userId: B });
    await call('POST', '/api/follows', D, { userId: B });
    await call('POST', '/api/follows', A, { userId: B });
    await call('POST', '/api/follows', A, { userId: D }); // я подписана на Дашу
    await call('POST', '/api/follows', C, { userId: A }); // Катя подписана на меня
    let r = await call('GET', `/api/follows/${B}/followers`, A);
    expect(r.body.data.people).toEqual([
      { id: A, name: 'Аня', avatarUrl: null, isMe: true, iFollow: false, followsMe: false },
      { id: D, name: 'Даша', avatarUrl: 'https://x/d.jpg', isMe: false, iFollow: true, followsMe: false },
      { id: C, name: 'Катя', avatarUrl: null, isMe: false, iFollow: false, followsMe: true },
    ]);
    expect(r.body.data.nextCursor).toBeNull();
    user(A).blockedUsers = [D];
    user(C).isBanned = true;
    r = await call('GET', `/api/follows/${B}/followers`, A);
    expect(r.body.data.people.map((p) => p.id)).toEqual([A]);
  });

  test('подписки участницы и курсор по страницам', async () => {
    await call('POST', '/api/follows', B, { userId: A });
    await call('POST', '/api/follows', B, { userId: C });
    await call('POST', '/api/follows', B, { userId: D });
    const p1 = await follows.listPeople(A, B, 'following', null, 2);
    expect(p1.people.map((p) => p.id)).toEqual([D, C]);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = await follows.listPeople(A, B, 'following', p1.nextCursor, 2);
    expect(p2.people.map((p) => p.id)).toEqual([A]);
    expect(p2.nextCursor).toBeNull();
  });

  test('списки заблокированной в любую сторону — 404', async () => {
    user(B).blockedUsers = [A];
    expect((await call('GET', `/api/follows/${B}/followers`, A)).status).toBe(404);
    expect((await call('GET', `/api/follows/${B}/following`, A)).status).toBe(404);
  });

  test('GET /counts — мои числа', async () => {
    await call('POST', '/api/follows', A, { userId: B });
    await call('POST', '/api/follows', C, { userId: A });
    await call('POST', '/api/follows', D, { userId: A });
    const r = await call('GET', '/api/follows/counts', A);
    expect(r.body.data).toEqual({ followersCount: 2, followingCount: 1 });
  });

  test('счётчики, отношение, взаимные', async () => {
    await call('POST', '/api/follows', A, { userId: B });
    await call('POST', '/api/follows', B, { userId: A });
    await call('POST', '/api/follows', A, { userId: C });
    await call('POST', '/api/follows', D, { userId: A });
    expect(await follows.counts(A)).toEqual({ followersCount: 2, followingCount: 2 });
    expect(await follows.relation(A, C)).toMatchObject({ iFollow: true, followsMe: false });
    expect(await follows.relation(A, D)).toMatchObject({ iFollow: false, followsMe: true });
    expect(await follows.mutualIds(A)).toEqual([B]);
    expect([...(await follows.followingIds(A))].sort()).toEqual([B, C]);
  });

  test('превью подписчиц: с фото первыми, до 3, без заблокированных мной', async () => {
    const E = '64a000000000000000000005';
    User.__store.push({ _id: E, name: 'Ева', blockedUsers: [] });
    for (const who of [A, C, D, E]) {await call('POST', '/api/follows', who, { userId: B });}
    const viewer = '64a000000000000000000009';
    const prev = await follows.followersPreview(B, new Set([C]), viewer);
    expect(prev.map((p) => p.name)).toEqual(['Даша', 'Ева', 'Аня']);
  });
});

describe('перенос друзей в подписки (скрипт)', () => {
  test('друзья → две подписки, заявка → подписка отправившей, прочее — ничего', () => {
    const at = new Date('2026-12-01T00:00:00Z');
    expect(followsOf({ requesterId: A, addresseeId: B, status: 'accepted', acceptedAt: at })).toEqual([
      { followerId: A, followingId: B, at },
      { followerId: B, followingId: A, at },
    ]);
    expect(followsOf({ requesterId: C, addresseeId: A, status: 'pending', createdAt: at })).toEqual([
      { followerId: C, followingId: A, at },
    ]);
    expect(followsOf({ requesterId: C, addresseeId: A, status: 'other' })).toEqual([]);
  });

  test('старые уведомления о дружбе → «X подписалась на вас»', () => {
    const want = (name) => ({ type: 'new_follower', title: 'Новая подписчица', body: `${name} подписалась на вас` });
    expect(followerText({ type: 'friend_request', body: 'Вера хочет добавить вас в друзья' })).toEqual(want('Вера'));
    expect(followerText({ type: 'friend_accepted', body: 'Вы теперь друзья с Аня К.' })).toEqual(want('Аня К.'));
    expect(followerText({ type: 'friend_request', body: '' })).toEqual(want('Участница'));
  });
});
