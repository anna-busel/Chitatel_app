/**
 * Удаление аккаунта (UPDATES-PLAN A4) — 10.12.2026, R4: вместе с аккаунтом
 * стираются полка (ShelfItem + файлы фото) и активность серии (DailyActivity),
 * поля серии и пояс в User обнуляются. 18.12.2026 (лента H): и фото в ленте с
 * лайками — до активности серии. 19.12.2026: и подписки в обе стороны.
 * Остальное удаление — как было.
 *
 * БД не нужна: модели и сервисы подменены jest.mock.
 */
jest.mock('../src/config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/services/auth.service', () => ({}));
jest.mock('../src/services/google-auth.service', () => ({}));
jest.mock('../src/services/apple-auth.service', () => ({ revokeAppleAccess: jest.fn(async () => true) }));
jest.mock('../src/models/User', () => ({ findById: jest.fn(), updateOne: jest.fn(async () => ({})) }));
jest.mock('../src/models/Quote', () => ({ deleteMany: jest.fn() }));
jest.mock('../src/models/WeeklyReport', () => ({ deleteMany: jest.fn() }));
jest.mock('../src/models/Progress', () => ({ deleteMany: jest.fn() }));
jest.mock('../src/models/ChatReadState', () => ({ deleteMany: jest.fn() }));
jest.mock('../src/models/Friendship', () => ({ deleteMany: jest.fn() }));
jest.mock('../src/services/follow.service', () => ({ deleteAllFor: jest.fn() }));
jest.mock('../src/services/review.service', () => ({ deleteUserReviews: jest.fn() }));
jest.mock('../src/services/shelf.service', () => ({ deleteUserShelf: jest.fn() }));
jest.mock('../src/services/streak.service', () => ({ deleteUserActivity: jest.fn() }));
jest.mock('../src/services/feed.service', () => ({ deleteUserFeed: jest.fn() }));
jest.mock('../src/middleware/auth', () => ({
  requireAuth: (req, _res, next) => {
    req.user = { userId: req.headers['x-test-user'] };
    next();
  },
}));

const express = require('express');
const User = require('../src/models/User');
const { deleteUserShelf } = require('../src/services/shelf.service');
const { deleteUserActivity } = require('../src/services/streak.service');
const { deleteUserFeed } = require('../src/services/feed.service');
const { deleteAllFor } = require('../src/services/follow.service');
const authRoutes = require('../src/routes/auth');
const { errorHandler } = require('../src/middleware/error');

const A = '64a000000000000000000001';

let server;
let baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRoutes);
  app.use(errorHandler);
  server = app.listen(0, () => {
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    done();
  });
});
afterAll((done) => { server.close(done); });

test('удаление аккаунта стирает полку, ленту и серию, обнуляет поля серии и пояс', async () => {
  User.findById.mockReturnValue({ select: () => ({ lean: async () => ({ _id: A, authProvider: 'email' }) }) });
  const res = await fetch(`${baseUrl}/api/auth/account`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json', 'x-test-user': A },
    body: JSON.stringify({ confirm: 'УДАЛИТЬ' }),
  });
  expect(res.status).toBe(200);
  expect(deleteUserShelf).toHaveBeenCalledWith(A);
  expect(deleteUserActivity).toHaveBeenCalledWith(A);
  expect(deleteUserFeed).toHaveBeenCalledWith(A);
  expect(deleteAllFor).toHaveBeenCalledWith(A);
  // Лента — раньше серии: фото дня ссылаются на фото ленты.
  expect(deleteUserFeed.mock.invocationCallOrder[0])
    .toBeLessThan(deleteUserActivity.mock.invocationCallOrder[0]);
  const [, update] = User.updateOne.mock.calls[0];
  expect(update.$set).toMatchObject({
    isDeleted: true,
    streakCurrent: 0,
    streakBest: 0,
    streakFreezes: 0,
    streakLastDate: null,
    streakPushDate: null,
    timezone: null,
  });
});
