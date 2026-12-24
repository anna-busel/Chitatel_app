/**
 * CH — доработки чата клуба (18.12.2026).
 *
 * - CH1: несколько закреплённых (club-pins.service, POST /pin, GET /chat →
 *   pinnedMessages / pinnedMessage, удаление закреплённого);
 * - CH2: ссылки на сообщения — разрешены участницам, /chat/locate/:id,
 *   страница /m/:id и файлы проверки домена;
 * - CH4: GET /chat/search — слово, фильтры anna/photo/voice, курсор;
 * - CH5: mentionIds на первой странице чата.
 *
 * БД не нужна: модели подменены jest.mock, запросы идут в мини-express.
 */

jest.mock('../src/config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));
jest.mock('../src/models/ChatMessage', () => ({
  ALLOWED_REACTIONS: [],
  find: jest.fn(),
  findById: jest.fn(),
  countDocuments: jest.fn(),
  create: jest.fn(),
  updateOne: jest.fn(),
  updateMany: jest.fn(),
}));
jest.mock('../src/models/ChatReadState', () => ({
  findOne: jest.fn(),
  updateOne: jest.fn(),
}));
jest.mock('../src/models/QAQuestion', () => ({}));
jest.mock('../src/models/User', () => ({ findById: jest.fn(), find: jest.fn() }));
jest.mock('../src/models/ClubMonth', () => ({
  findById: jest.fn(),
  findOne: jest.fn(),
  updateOne: jest.fn(),
}));
jest.mock('../src/models/Report', () => ({}));
jest.mock('../src/models/Book', () => ({}));
jest.mock('../src/socket', () => ({ emitToClub: jest.fn() }));
jest.mock('../src/services/image.service', () => ({ MAX_FILE_SIZE_BYTES: 1024 }));
jest.mock('../src/services/voice.service', () => ({ MAX_FILE_SIZE_BYTES: 1024 }));
jest.mock('../src/services/club-chat-push.service', () => ({
  notifyAnnaMessage: jest.fn(() => Promise.resolve()),
  notifyChatMessage: jest.fn(() => Promise.resolve()),
}));
jest.mock('../src/services/chat-unread.service', () => ({
  getReadState: jest.fn(() => Promise.resolve(null)),
  markRead: jest.fn(() => Promise.resolve()),
}));
jest.mock('../src/services/push.service', () => ({ sendToUser: jest.fn() }));
jest.mock('../src/middleware/auth', () => {
  const { AppError } = jest.requireActual('../src/middleware/error');
  return {
    requireAuth: (req, _res, next) => {
      const id = req.headers['x-test-user'];
      if (!id) {
        return next(new AppError('UNAUTHORIZED', 'Токен не предоставлен', 401));
      }
      req.user = { userId: id };
      return next();
    },
  };
});

const express = require('express');
const ChatMessage = require('../src/models/ChatMessage');
const User = require('../src/models/User');
const ClubMonth = require('../src/models/ClubMonth');
const chatUnread = require('../src/services/chat-unread.service');
const { emitToClub } = require('../src/socket');
const clubRoutes = require('../src/routes/club');
const appLinks = require('../src/routes/app-links');
const clubPins = require('../src/services/club-pins.service');
const { errorHandler } = require('../src/middleware/error');

const ME = '64a000000000000000000001';
const ADMIN = '64a000000000000000000009';
const BLOCKED = '64a000000000000000000003';
const CLUB = '64c000000000000000000001';
const OTHER_CLUB = '64c000000000000000000002';
const M = (n) => `64e0000000000000000000${String(n).padStart(2, '0')}`;

const CLUB_DOC = {
  _id: CLUB,
  year: 2026,
  month: 12,
  startsAt: new Date('2020-01-01T00:00:00Z'),
  endsAt: new Date('2035-01-01T00:00:00Z'),
};

const subscriber = (extra = {}) => ({
  subscriptionStatus: 'basic',
  subscriptionPlan: 'monthly',
  subscriptionExpiresAt: new Date('2099-01-01T00:00:00Z'),
  clubMonthsEntitled: ['2026-12'],
  role: 'user',
  name: 'Участница',
  isBanned: false,
  blockedUsers: [],
  ...extra,
});

let USERS;
let CLUBS;

function chain(value) {
  const q = {
    calls: {},
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
  };
  ['populate', 'sort', 'skip', 'limit', 'select', 'lean'].forEach((m) => {
    q[m] = jest.fn((...args) => {
      q.calls[m] = args;
      return q;
    });
  });
  return q;
}

let server;
let baseUrl;

beforeAll((done) => {
  const app = express();
  app.set('io', { fake: true });
  app.use(express.json());
  app.use(appLinks);
  app.use('/api/club', clubRoutes);
  app.use(errorHandler);
  server = app.listen(0, () => {
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    done();
  });
});

afterAll((done) => {
  server.close(done);
});

beforeEach(() => {
  jest.clearAllMocks();
  USERS = {
    [ME]: subscriber(),
    [ADMIN]: subscriber({ role: 'admin', name: 'Анна', clubMonthsEntitled: [] }),
  };
  CLUBS = { [CLUB]: { ...CLUB_DOC } };
  User.findById.mockImplementation((id) => chain(USERS[String(id)] || null));
  User.find.mockReturnValue(chain([]));
  ClubMonth.findById.mockImplementation((id) => chain(CLUBS[String(id)] || null));
  ClubMonth.updateOne.mockImplementation(async (q, upd) => {
    const c = CLUBS[String(q._id)];
    if (c && upd.$set) Object.assign(c, upd.$set);
    return {};
  });
  ChatMessage.updateOne.mockResolvedValue({});
  ChatMessage.updateMany.mockResolvedValue({});
  ChatMessage.find.mockReturnValue(chain([]));
  chatUnread.getReadState.mockResolvedValue(null);
});

async function call(method, path, { user, body, ua } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (ua) headers['user-agent'] = ua;
  if (user) headers['x-test-user'] = user;
  const res = await fetch(baseUrl + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {
    json = null;
  }
  return { status: res.status, body: json, text, type: res.headers.get('content-type'), headers: res.headers };
}

const msg = (n, extra = {}) => ({
  _id: M(n),
  clubMonthId: CLUB,
  userId: { _id: ADMIN, name: 'Анна' },
  type: 'text',
  text: `сообщение ${n}`,
  createdAt: new Date(Date.UTC(2026, 11, 1, 10, n)),
  deletedAt: null,
  isHidden: false,
  ...extra,
});

/* ------------------------------ CH1 ------------------------------ */

describe('CH1 club-pins.service', () => {
  test('pinnedIdsOf: старый одиночный закреп читается как список из одного', () => {
    expect(clubPins.pinnedIdsOf({ pinnedMessageId: M(1) })).toEqual([M(1)]);
    expect(clubPins.pinnedIdsOf({ pinnedMessageIds: [M(1), M(2)], pinnedMessageId: M(2) })).toEqual([M(1), M(2)]);
    expect(clubPins.pinnedIdsOf(null)).toEqual([]);
  });

  test('pinPayload: последний + все новые первыми', () => {
    expect(clubPins.pinPayload([M(1), M(2), M(3)])).toEqual({
      pinnedMessageId: M(3),
      pinnedMessageIds: [M(3), M(2), M(1)],
    });
    expect(clubPins.pinPayload([])).toEqual({ pinnedMessageId: null, pinnedMessageIds: [] });
  });

  test('addPin добавляет, а не заменяет; повтор переносит в конец; pinnedMessageId = последний', async () => {
    CLUBS[CLUB].pinnedMessageId = M(1); // закреп до 1.0.8
    expect(await clubPins.addPin(CLUB, M(2))).toEqual([M(1), M(2)]);
    expect(CLUBS[CLUB].pinnedMessageId).toBe(M(2));
    expect(await clubPins.addPin(CLUB, M(1))).toEqual([M(2), M(1)]);
    expect(CLUBS[CLUB].pinnedMessageId).toBe(M(1));
    expect(ChatMessage.updateOne).toHaveBeenCalledWith({ _id: M(1) }, { $set: { isPinned: true } });
  });

  test(`больше ${clubPins.MAX_PINS} — самый старый снимается`, async () => {
    CLUBS[CLUB].pinnedMessageIds = Array.from({ length: clubPins.MAX_PINS }, (_, i) => M(i + 1));
    const ids = await clubPins.addPin(CLUB, M(99));
    expect(ids).toHaveLength(clubPins.MAX_PINS);
    expect(ids[0]).toBe(M(2));
    expect(ChatMessage.updateMany).toHaveBeenCalledWith(
      { _id: { $in: [M(1)] } },
      { $set: { isPinned: false } }
    );
  });

  test('removePin убирает одно; clearPins — все', async () => {
    CLUBS[CLUB].pinnedMessageIds = [M(1), M(2), M(3)];
    expect(await clubPins.removePin(CLUB, M(3))).toEqual([M(1), M(2)]);
    expect(CLUBS[CLUB].pinnedMessageId).toBe(M(2));
    expect(await clubPins.clearPins(CLUB)).toEqual([]);
    expect(CLUBS[CLUB].pinnedMessageId).toBeNull();
  });
});

describe('CH1 POST /chat/:id/pin и GET /chat', () => {
  beforeEach(() => {
    ChatMessage.findById.mockImplementation((id) => ({
      ...msg(Number(String(id).slice(-2))),
      clubMonthId: { equals: (x) => String(x) === CLUB },
      save: jest.fn(),
    }));
  });

  test('Анна закрепляет два — оба в списке, событие с обоими', async () => {
    await call('POST', `/api/club/${CLUB}/chat/${M(1)}/pin`, { user: ADMIN, body: { pinned: true } });
    const r = await call('POST', `/api/club/${CLUB}/chat/${M(2)}/pin`, { user: ADMIN, body: { pinned: true } });
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual({ pinnedMessageId: M(2), pinnedMessageIds: [M(2), M(1)] });
    expect(emitToClub).toHaveBeenLastCalledWith(expect.anything(), CLUB, 'chat:pin_changed', {
      pinnedMessageId: M(2),
      pinnedMessageIds: [M(2), M(1)],
    });
  });

  test('открепить одно — остальные остаются', async () => {
    CLUBS[CLUB].pinnedMessageIds = [M(1), M(2)];
    const r = await call('POST', `/api/club/${CLUB}/chat/${M(2)}/pin`, { user: ADMIN, body: { pinned: false } });
    expect(r.body.data).toEqual({ pinnedMessageId: M(1), pinnedMessageIds: [M(1)] });
  });

  test('участница закреплять не может', async () => {
    const r = await call('POST', `/api/club/${CLUB}/chat/${M(1)}/pin`, { user: ME, body: { pinned: true } });
    expect(r.status).toBe(403);
  });

  test('GET /chat: pinnedMessages новые первыми, без удалённых, скрытых и заблокированных', async () => {
    USERS[ME].blockedUsers = [BLOCKED];
    CLUBS[CLUB].pinnedMessageIds = [M(1), M(2), M(3), M(4), M(5)];
    ChatMessage.find.mockImplementation((filter) => {
      if (filter._id && filter._id.$in) {
        return chain([
          msg(1),
          msg(2, { deletedAt: new Date() }),
          msg(3, { isHidden: true }),
          msg(4, { userId: { _id: BLOCKED, name: 'X' } }),
          msg(5),
        ]);
      }
      return chain([]);
    });
    const r = await call('GET', `/api/club/${CLUB}/chat`, { user: ME });
    expect(r.status).toBe(200);
    expect(r.body.data.pinnedMessages.map((m) => m._id)).toEqual([M(5), M(1)]);
    expect(r.body.data.pinnedMessage._id).toBe(M(5));
  });

  test('GET /chat со старым одиночным закрепом (до 1.0.8)', async () => {
    CLUBS[CLUB].pinnedMessageId = M(7);
    ChatMessage.find.mockImplementation((filter) =>
      chain(filter._id && filter._id.$in ? [msg(7)] : [])
    );
    const r = await call('GET', `/api/club/${CLUB}/chat`, { user: ME });
    expect(r.body.data.pinnedMessages.map((m) => m._id)).toEqual([M(7)]);
    expect(r.body.data.pinnedMessage._id).toBe(M(7));
  });

  test('удаление закреплённого убирает его из закрепов', async () => {
    CLUBS[CLUB].pinnedMessageIds = [M(1), M(2)];
    ChatMessage.findById.mockImplementation(() =>
      Promise.resolve({
        ...msg(2, { userId: ADMIN, isPinned: true }),
        userId: { equals: (x) => String(x) === ADMIN, toString: () => ADMIN },
        save: jest.fn(),
      })
    );
    const r = await call('DELETE', `/api/club/chat/${M(2)}`, { user: ADMIN });
    expect(r.status).toBe(200);
    expect(CLUBS[CLUB].pinnedMessageIds).toEqual([M(1)]);
    expect(emitToClub).toHaveBeenCalledWith(expect.anything(), CLUB, 'chat:pin_changed', {
      pinnedMessageId: M(1),
      pinnedMessageIds: [M(1)],
    });
  });
});

/* ------------------------------ CH2 ------------------------------ */

describe('CH2 ссылки на сообщения', () => {
  beforeEach(() => {
    ChatMessage.create.mockImplementation(async (doc) => ({ _id: M(50), ...doc }));
    ChatMessage.findById.mockImplementation(() =>
      chain({ ...msg(50), userId: { _id: ME, name: 'Участница' } })
    );
    ChatMessage.countDocuments.mockResolvedValue(0);
  });

  test('участнице можно отправить ссылку на сообщение клуба', async () => {
    const r = await call('POST', `/api/club/${CLUB}/chat`, {
      user: ME,
      body: { text: `Вот тезисы https://api.chitatel.app/m/${M(1)} и https://ru.chitatel.app/m/${M(2)}` },
    });
    expect(r.status).toBe(201);
  });

  test('другие ссылки участнице по-прежнему нельзя', async () => {
    for (const text of [
      'смотрите site.ru',
      `https://api.chitatel.app/m/${M(1)}/x`,
      'https://api.chitatel.app/legal/privacy',
      `https://evil.com/m/${M(1)}`,
    ]) {
      const r = await call('POST', `/api/club/${CLUB}/chat`, { user: ME, body: { text } });
      expect([text, r.status]).toEqual([text, 403]);
      expect(r.body.error.code).toBe('LINK_NOT_ALLOWED');
    }
  });

  test('GET /chat/locate/:id → клуб сообщения', async () => {
    ChatMessage.findById.mockReturnValue(chain({ _id: M(1), clubMonthId: CLUB, userId: ADMIN }));
    const r = await call('GET', `/api/club/chat/locate/${M(1)}`, { user: ME });
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual({ clubMonthId: CLUB, messageId: M(1) });
  });

  test('locate: удалённое, от заблокированной или без доступа к клубу — отказ', async () => {
    ChatMessage.findById.mockReturnValueOnce(chain({ _id: M(1), clubMonthId: CLUB, userId: ADMIN, deletedAt: new Date() }));
    expect((await call('GET', `/api/club/chat/locate/${M(1)}`, { user: ME })).status).toBe(404);

    USERS[ME].blockedUsers = [BLOCKED];
    ChatMessage.findById.mockReturnValueOnce(chain({ _id: M(1), clubMonthId: CLUB, userId: BLOCKED }));
    expect((await call('GET', `/api/club/chat/locate/${M(1)}`, { user: ME })).status).toBe(404);

    ChatMessage.findById.mockReturnValueOnce(chain({ _id: M(1), clubMonthId: OTHER_CLUB, userId: ADMIN }));
    expect((await call('GET', `/api/club/chat/locate/${M(1)}`, { user: ME })).status).toBe(403);

    expect((await call('GET', `/api/club/chat/locate/${M(1)}`)).status).toBe(401);
  });

  test('страница /m/:id и файлы проверки домена', async () => {
    const page = await call('GET', `/m/${M(1)}`);
    expect(page.status).toBe(200);
    expect(page.type).toMatch(/text\/html/);
    expect(page.text).toContain('play.google.com/store/apps/details?id=app.chitatel');
    expect(page.text).toContain('apps.apple.com/app/id6779357856');
    expect(page.text).not.toContain('сообщение 1');
    expect(page.text).not.toContain('<script'); // компьютер: только магазины

    // 24.12.2026: айфон — сам открывает chitatel://, не вышло — App Store.
    const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Telegram-iOS';
    const ios = await call('GET', `/m/${M(1).toUpperCase()}`, { ua: IPHONE });
    expect(ios.status).toBe(200);
    expect(ios.text).toContain(`chitatel://app/m/${M(1)}`);
    expect(ios.text).toContain('Скачать в App Store');
    expect(ios.text).not.toContain('Google Play');
    const nonce = /<script nonce="([^"]+)"/.exec(ios.text)[1];
    expect(ios.headers.get('content-security-policy')).toContain(`script-src 'nonce-${nonce}'`);

    // Android — intent:// с запасным адресом Google Play.
    const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile';
    const and = await call('GET', `/m/${M(1)}`, { ua: ANDROID });
    expect(and.text).toContain(
      `intent://app/m/${M(1)}#Intent;scheme=chitatel;package=app.chitatel;` +
        `S.browser_fallback_url=${encodeURIComponent('https://play.google.com/store/apps/details?id=app.chitatel')};end`
    );
    expect(and.text).not.toContain('App Store');

    expect((await call('GET', `/m/${M(1)}x`)).status).toBe(404);

    const aasa = await call('GET', '/.well-known/apple-app-site-association');
    expect(aasa.type).toMatch(/application\/json/);
    expect(aasa.body.applinks.details[0].appIDs).toEqual(['669ZY8S56N.app.chitatel.ios']);
    expect(aasa.body.applinks.details[0].components).toEqual([{ '/': '/m/*' }]);

    process.env.ANDROID_CERT_SHA256 = 'aa:bb, cc:dd';
    const al = await call('GET', '/.well-known/assetlinks.json');
    delete process.env.ANDROID_CERT_SHA256;
    expect(al.body[0].target).toEqual({
      namespace: 'android_app',
      package_name: 'app.chitatel',
      sha256_cert_fingerprints: ['AA:BB', 'CC:DD'],
    });
  });
});

/* ------------------------------ CH4 ------------------------------ */

describe('CH4 GET /chat/search', () => {
  test('слово ищется без регистра, спецсимволы экранируются, удалённые/скрытые/заблокированные отсечены', async () => {
    USERS[ME].blockedUsers = [BLOCKED];
    const q = chain([msg(1)]);
    ChatMessage.find.mockReturnValue(q);
    const r = await call('GET', `/api/club/${CLUB}/chat/search?q=${encodeURIComponent('тезисы (1)')}`, { user: ME });
    expect(r.status).toBe(200);
    expect(r.body.data.messages).toHaveLength(1);
    const filter = ChatMessage.find.mock.calls[0][0];
    expect(filter).toMatchObject({
      clubMonthId: CLUB,
      deletedAt: null,
      isHidden: { $ne: true },
      text: { $regex: 'тезисы \\(1\\)', $options: 'i' },
    });
    expect(filter.userId.$nin.map(String)).toEqual([BLOCKED]);
    expect(q.calls.sort).toEqual([{ createdAt: -1 }]);
  });

  test('без слова и без фильтра — 400; одно слово в 1 букву — 400', async () => {
    expect((await call('GET', `/api/club/${CLUB}/chat/search`, { user: ME })).status).toBe(400);
    expect((await call('GET', `/api/club/${CLUB}/chat/search?q=а`, { user: ME })).status).toBe(400);
  });

  test('«Только Анна» — сообщения ведущей без слова', async () => {
    User.find.mockReturnValue(chain([{ _id: ADMIN }]));
    ChatMessage.find.mockReturnValue(chain([]));
    const r = await call('GET', `/api/club/${CLUB}/chat/search?filter=anna`, { user: ME });
    expect(r.status).toBe(200);
    expect(User.find).toHaveBeenCalledWith({ role: 'admin', staffOnly: { $ne: true } });
    const filter = ChatMessage.find.mock.calls[0][0];
    expect(filter.userId.$in.map(String)).toEqual([ADMIN]);
    expect(filter.text).toBeUndefined();
  });

  test('«Фото» и «Голосовые» — по типу, курсор before', async () => {
    ChatMessage.find.mockReturnValue(chain([]));
    await call('GET', `/api/club/${CLUB}/chat/search?filter=photo&before=2026-12-10T00:00:00.000Z`, { user: ME });
    expect(ChatMessage.find.mock.calls[0][0]).toMatchObject({
      type: 'image',
      createdAt: { $lt: new Date('2026-12-10T00:00:00.000Z') },
    });
    await call('GET', `/api/club/${CLUB}/chat/search?filter=voice`, { user: ME });
    expect(ChatMessage.find.mock.calls[1][0].type).toBe('voice');
  });

  test('без доступа к клубу — 403', async () => {
    USERS[ME].clubMonthsEntitled = ['2026-11'];
    const r = await call('GET', `/api/club/${CLUB}/chat/search?q=тезисы`, { user: ME });
    expect(r.status).toBe(403);
  });
});

/* ------------------------------ CH5 ------------------------------ */

describe('CH5 mentionIds на первой странице чата', () => {
  test('ответы на мои и упоминания меня после «прочитано до», без моих и заблокированных', async () => {
    USERS[ME].blockedUsers = [BLOCKED];
    const lastReadAt = new Date('2026-12-15T00:00:00Z');
    chatUnread.getReadState.mockResolvedValue({ lastReadAt, lastReadMessageId: M(9) });
    ChatMessage.find.mockImplementation((filter) => {
      if (filter.userId === ME) return chain([{ _id: M(10) }, { _id: M(11) }]);
      if (filter.$or) return chain([{ _id: M(20) }, { _id: M(21) }]);
      return chain([]);
    });
    const r = await call('GET', `/api/club/${CLUB}/chat`, { user: ME });
    expect(r.status).toBe(200);
    expect(r.body.data.mentionIds).toEqual([M(20), M(21)]);
    const f = ChatMessage.find.mock.calls.find(([x]) => x.$or)[0];
    expect(f.createdAt).toEqual({ $gt: lastReadAt });
    expect(f.userId.$nin.map(String)).toEqual([BLOCKED, ME]);
    expect(f.$or).toEqual([{ mentions: ME }, { replyToId: { $in: [M(10), M(11)] } }]);
  });

  test('на следующих страницах (before) не считается', async () => {
    ChatMessage.find.mockReturnValue(chain([]));
    const r = await call('GET', `/api/club/${CLUB}/chat?before=2026-12-10T00:00:00.000Z`, { user: ME });
    expect(r.body.data.mentionIds).toEqual([]);
    expect(ChatMessage.find).toHaveBeenCalledTimes(1);
  });
});
