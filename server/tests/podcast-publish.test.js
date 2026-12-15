/**
 * Пуш запланированных подкастов (UPDATES-PLAN PS, 16.12.2026):
 * services/club-podcast.service.sendDuePodcastPushes — раз в минуту из cron.
 * Флаг pushPending снимается атомарно до рассылки, поэтому пуш не уходит
 * дважды; будущие и уже разосланные не трогаются.
 */

jest.mock('../src/config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/models/ClubMonth', () => ({ find: jest.fn(), updateOne: jest.fn() }));
jest.mock('../src/services/push.service', () => ({ sendToUsers: jest.fn() }));
jest.mock('../src/services/club-chat-push.service', () => ({ findClubReaders: jest.fn() }));

const ClubMonth = require('../src/models/ClubMonth');
const pushService = require('../src/services/push.service');
const { findClubReaders } = require('../src/services/club-chat-push.service');
const { sendDuePodcastPushes, isPodcastPublished } = require('../src/services/club-podcast.service');

const NOW = new Date('2026-12-20T12:00:30Z'); // 15:00:30 МСК
const club = () => ({
  _id: 'c1',
  podcasts: [
    { _id: 'due', title: 'Пора', publishedAt: new Date('2026-12-20T12:00:00Z'), pushPending: true },
    { _id: 'future', title: 'Завтра', publishedAt: new Date('2026-12-21T12:00:00Z'), pushPending: true },
    { _id: 'nopush', title: 'Без пуша', publishedAt: new Date('2026-12-20T11:00:00Z'), pushPending: false },
  ],
});

function leanOf(v) {
  return { lean: () => Promise.resolve(v) };
}

beforeEach(() => {
  jest.clearAllMocks();
  findClubReaders.mockResolvedValue([{ _id: 'u1' }]);
  pushService.sendToUsers.mockResolvedValue({ total: 1, sent: 1 });
});

test('isPodcastPublished: прошлое и «сейчас» — да, будущее — нет', () => {
  expect(isPodcastPublished({ publishedAt: new Date('2026-12-20T12:00:30Z') }, NOW)).toBe(true);
  expect(isPodcastPublished({ publishedAt: new Date('2026-12-20T12:00:31Z') }, NOW)).toBe(false);
  expect(isPodcastPublished({}, NOW)).toBe(true);
});

test('рассылает только наступившие с pushPending; флаг снимается до пуша', async () => {
  ClubMonth.find.mockReturnValue(leanOf([club()]));
  const order = [];
  ClubMonth.updateOne.mockImplementation(async () => { order.push('mark'); return { modifiedCount: 1 }; });
  pushService.sendToUsers.mockImplementation(async () => { order.push('push'); return { total: 1, sent: 1 }; });

  const n = await sendDuePodcastPushes(NOW);
  expect(n).toBe(1);
  expect(ClubMonth.updateOne).toHaveBeenCalledTimes(1);
  const [filter, update] = ClubMonth.updateOne.mock.calls[0];
  expect(filter.podcasts.$elemMatch).toEqual({ _id: 'due', pushPending: true });
  expect(update.$set['podcasts.$.pushPending']).toBe(false);
  expect(update.$set['podcasts.$.pushSentAt']).toBe(NOW);
  expect(order).toEqual(['mark', 'push']);
  expect(pushService.sendToUsers).toHaveBeenCalledWith(
    [{ _id: 'u1' }],
    expect.objectContaining({ title: 'Новый подкаст Анны', body: 'Пора', data: expect.objectContaining({ podcastId: 'due' }) }),
    'newAudio'
  );
  const q = ClubMonth.find.mock.calls[0][0];
  expect(q.podcasts.$elemMatch.publishedAt.$lte).toBe(NOW);
});

test('флаг уже снят другим процессом — пуш не уходит второй раз', async () => {
  ClubMonth.find.mockReturnValue(leanOf([club()]));
  ClubMonth.updateOne.mockResolvedValue({ modifiedCount: 0 });
  expect(await sendDuePodcastPushes(NOW)).toBe(0);
  expect(pushService.sendToUsers).not.toHaveBeenCalled();
});

test('ошибка рассылки не роняет планировщик', async () => {
  ClubMonth.find.mockReturnValue(leanOf([club()]));
  ClubMonth.updateOne.mockResolvedValue({ modifiedCount: 1 });
  findClubReaders.mockRejectedValue(new Error('db down'));
  await expect(sendDuePodcastPushes(NOW)).resolves.toBe(1);
});
