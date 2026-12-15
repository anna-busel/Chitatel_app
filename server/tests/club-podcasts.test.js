/**
 * Подкасты Анны в клубе (UPDATES-PLAN PD, 30.11.2026).
 *
 * Приложение:
 * - GET /api/club/:id отдаёт podcasts без audioFilename, новые сверху;
 * - GET /api/club/:id/podcasts/:pid/audio — signed URL, только с доступом.
 * Админка:
 * - POST /api/admin/club/:id/podcasts: mp3 кладётся как есть, ogg и прочее
 *   переводится ffmpeg в mp3; notify=true — пуш тем, кто видит клуб;
 *   чужой формат — 400;
 * - PATCH меняет название, DELETE убирает подкаст и файл.
 * Отложенная публикация (PS, 16.12.2026): publishAt в будущем — подкаста нет
 * в клубе и ссылки на аудио до этого времени, пуш ждёт cron; перенос и
 * «Опубликовать сейчас».
 *
 * БД не нужна: модели подменены jest.mock, ffmpeg/ffprobe — mock execFile.
 */

const os = require('os');
const path = require('path');
const fs = require('fs');

const AUDIO_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'podcasts-test-'));
process.env.AUDIO_BASE_PATH = AUDIO_DIR;

jest.mock('child_process', () => {
  const actual = jest.requireActual('child_process');
  const { promisify } = jest.requireActual('util');
  const run = (cmd, args) => {
    if (cmd === 'ffprobe') {return { stdout: '1265.4\n', stderr: '' };}
    if (cmd === 'ffmpeg') {
      // Последний аргумент — путь результата: «конвертируем».
      require('fs').writeFileSync(args[args.length - 1], 'mp3');
      return { stdout: '', stderr: '' };
    }
    throw new Error('unknown cmd');
  };
  const execFile = jest.fn((cmd, args, opts, cb) => {
    const done = typeof opts === 'function' ? opts : cb;
    try {
      const r = run(cmd, args);
      return done(null, r.stdout, r.stderr);
    } catch (e) {
      return done(e);
    }
  });
  // Как у настоящего execFile: promisify отдаёт { stdout, stderr }.
  execFile[promisify.custom] = (cmd, args) => {
    execFile.mock.calls.push([cmd, args]);
    try {
      return Promise.resolve(run(cmd, args));
    } catch (e) {
      return Promise.reject(e);
    }
  };
  return { ...actual, execFile };
});
jest.mock('../src/config/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));
jest.mock('../src/models/QAQuestion', () => ({}));
jest.mock('../src/models/User', () => ({ findById: jest.fn(), find: jest.fn() }));
jest.mock('../src/models/ClubMonth', () => ({ findById: jest.fn(), findOne: jest.fn() }));
jest.mock('../src/models/ChatMessage', () => ({ ALLOWED_REACTIONS: [] }));
jest.mock('../src/models/Report', () => ({}));
jest.mock('../src/models/Book', () => ({ findById: jest.fn() }));
jest.mock('../src/socket', () => ({ emitToClub: jest.fn() }));
jest.mock('../src/services/image.service', () => ({ MAX_FILE_SIZE_BYTES: 1024 }));
jest.mock('../src/services/voice.service', () => ({ MAX_FILE_SIZE_BYTES: 1024 }));
jest.mock('../src/services/club-chat-push.service', () => ({
  findClubReaders: jest.fn(),
}));
jest.mock('../src/services/chat-unread.service', () => ({}));
jest.mock('../src/services/push.service', () => ({ sendToUsers: jest.fn() }));
jest.mock('../src/crm/services/access.service', () => ({
  materialsForClubMonth: jest.fn(),
}));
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
    optionalAuth: (req, _res, next) => next(),
  };
});

const express = require('express');
const { execFile } = require('child_process');
const User = require('../src/models/User');
const ClubMonth = require('../src/models/ClubMonth');
const Book = require('../src/models/Book');
const pushService = require('../src/services/push.service');
const { findClubReaders } = require('../src/services/club-chat-push.service');
const clubRoutes = require('../src/routes/club');
const adminClubRoutes = require('../src/routes/admin-club');
const { errorHandler } = require('../src/middleware/error');

const ME = '64a000000000000000000001';
const STRANGER = '64a000000000000000000007';
const ADMIN = '64a000000000000000000009';
const CLUB = '64c000000000000000000001';
const P_OLD = '64d000000000000000000001';
const P_NEW = '64d000000000000000000002';

const subscriber = (extra = {}) => ({
  subscriptionStatus: 'basic',
  subscriptionPlan: 'monthly',
  subscriptionExpiresAt: new Date('2099-01-01T00:00:00Z'),
  clubMonthsEntitled: ['2026-12'],
  role: 'user',
  isBanned: false,
  ...extra,
});

const USERS = {
  [ME]: subscriber(),
  [STRANGER]: subscriber({ clubMonthsEntitled: ['2026-10'] }),
  [ADMIN]: subscriber({ role: 'admin' }),
};

function chain(value) {
  const q = {
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
  };
  ['populate', 'sort', 'skip', 'limit', 'select', 'lean'].forEach((m) => {
    q[m] = jest.fn(() => q);
  });
  return q;
}

// Запланированный подкаст (UPDATES-PLAN PS) — добавляется в тестах PS.
const P_SCHED = '64d000000000000000000003';
let withScheduled = false;
const scheduledPodcast = () => ({
  _id: P_SCHED,
  title: 'Через неделю',
  audioFilename: 'club-podcasts/2026-12/sched.mp3',
  duration: 600,
  publishedAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
  pushPending: true,
});

function clubPlain() {
  const c = clubPlainBase();
  if (withScheduled) {c.podcasts.push(scheduledPodcast());}
  return c;
}

function clubPlainBase() {
  return {
    _id: CLUB,
    year: 2026,
    month: 12,
    title: 'Мастер и Маргарита',
    bookId: '64b000000000000000000001',
    startsAt: new Date('2020-01-01T00:00:00Z'),
    endsAt: new Date('2035-01-01T00:00:00Z'),
    archiveUntilDate: new Date('2035-02-01T00:00:00Z'),
    meetings: [],
    podcasts: [
      {
        _id: P_OLD,
        title: 'Вопросы участниц, неделя 1',
        audioFilename: 'club-podcasts/2026-12/old.mp3',
        duration: 840,
        publishedAt: new Date('2026-12-01T10:00:00Z'),
      },
      {
        _id: P_NEW,
        title: 'О ревности и свободе',
        audioFilename: 'club-podcasts/2026-12/new.mp3',
        duration: 1265,
        publishedAt: new Date('2026-12-08T10:00:00Z'),
      },
    ],
  };
}

// Документ клуба для админки: podcasts — обычный массив, save — mock.
let clubDoc;
function makeClubDoc() {
  const d = clubPlain();
  d.save = jest.fn().mockResolvedValue(d);
  d.toObject = () => ({ ...d });
  return d;
}

let server;
let baseUrl;

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/club', clubRoutes);
  app.use('/api/admin/club', adminClubRoutes);
  app.use(errorHandler);
  server = app.listen(0, () => {
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    done();
  });
});

afterAll((done) => {
  fs.rmSync(AUDIO_DIR, { recursive: true, force: true });
  server.close(done);
});

beforeEach(() => {
  jest.clearAllMocks();
  withScheduled = false;
  clubDoc = makeClubDoc();
  User.findById.mockImplementation((id) => chain(USERS[String(id)] || null));
  ClubMonth.findById.mockImplementation((id) => {
    if (String(id) !== CLUB) {return chain(null);}
    // lean-запросы приложения получают копию, админка — документ.
    const q = chain(clubDoc);
    q.lean = jest.fn(() => chain(clubPlain()));
    q.select = jest.fn(() => q);
    return q;
  });
  Book.findById.mockImplementation(() => chain({ title: 'Мастер и Маргарита', bookSlug: 'mm' }));
  findClubReaders.mockResolvedValue([{ _id: ME }]);
  pushService.sendToUsers.mockResolvedValue({ total: 1, sent: 1 });
});

async function call(method, p, user, body) {
  const headers = {};
  if (user) {headers['x-test-user'] = user;}
  let payload;
  if (body instanceof FormData) {
    payload = body;
  } else if (body) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(baseUrl + p, { method, headers, body: payload });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

function audioForm(name, type, extra = {}) {
  const fd = new FormData();
  fd.append('audio', new Blob(['audio-bytes'], { type }), name);
  Object.entries(extra).forEach(([k, v]) => fd.append(k, v));
  return fd;
}

describe('приложение', () => {
  test('клуб отдаёт подкасты без имён файлов, новые сверху', async () => {
    const r = await call('GET', `/api/club/${CLUB}`, ME);
    expect(r.status).toBe(200);
    const list = r.body.data.club.podcasts;
    expect(list.map((p) => p.id)).toEqual([P_NEW, P_OLD]);
    expect(list[0]).toEqual({
      id: P_NEW,
      title: 'О ревности и свободе',
      duration: 1265,
      publishedAt: '2026-12-08T10:00:00.000Z',
    });
    expect(JSON.stringify(r.body)).not.toContain('audioFilename');
  });

  test('ссылка на аудио подкаста — signed URL', async () => {
    const r = await call('GET', `/api/club/${CLUB}/podcasts/${P_NEW}/audio`, ME);
    expect(r.status).toBe(200);
    expect(r.body.data.audioUrl).toMatch(
      /\/audio\/club-podcasts\/2026-12\/new\.mp3\?exp=\d+&sig=[0-9a-f]+$/
    );
    expect(r.body.data.duration).toBe(1265);
  });

  test('без доступа к клубу — 403, чужой подкаст — 404', async () => {
    const r1 = await call('GET', `/api/club/${CLUB}/podcasts/${P_NEW}/audio`, STRANGER);
    expect(r1.status).toBe(403);
    const r2 = await call(
      'GET',
      `/api/club/${CLUB}/podcasts/64d0000000000000000000ff/audio`,
      ME
    );
    expect(r2.status).toBe(404);
  });
});

describe('админка', () => {
  test('не админ — 403', async () => {
    const r = await call('POST', `/api/admin/club/${CLUB}/podcasts`, ME, audioForm('a.mp3', 'audio/mpeg', { title: 'X' }));
    expect(r.status).toBe(403);
  });

  test('mp3 кладётся как есть, без пуша по умолчанию', async () => {
    const r = await call(
      'POST',
      `/api/admin/club/${CLUB}/podcasts`,
      ADMIN,
      audioForm('podcast.mp3', 'audio/mpeg', { title: 'Новый выпуск' })
    );
    expect(r.status).toBe(200);
    expect(execFile.mock.calls.filter((c) => c[0] === 'ffmpeg')).toHaveLength(0);
    const added = clubDoc.podcasts[clubDoc.podcasts.length - 1];
    expect(added.title).toBe('Новый выпуск');
    expect(added.duration).toBe(1265);
    expect(added.audioFilename).toMatch(/^club-podcasts\/2026-12\/[0-9a-f]{24}\.mp3$/);
    expect(fs.readFileSync(path.join(AUDIO_DIR, added.audioFilename), 'utf8')).toBe('audio-bytes');
    expect(r.body.data.club.podcasts.map((p) => p.title)).toContain('Новый выпуск');
    expect(pushService.sendToUsers).not.toHaveBeenCalled();
  });

  test('ogg переводится в mp3, notify — пуш «Новый подкаст Анны»', async () => {
    const r = await call(
      'POST',
      `/api/admin/club/${CLUB}/podcasts`,
      ADMIN,
      audioForm('voice.ogg', 'audio/ogg', { title: 'Голосом', notify: 'true' })
    );
    expect(r.status).toBe(200);
    const ff = execFile.mock.calls.find((c) => c[0] === 'ffmpeg');
    expect(ff[1]).toEqual(expect.arrayContaining(['-c:a', 'libmp3lame', '-b:a', '128k']));
    const added = clubDoc.podcasts[clubDoc.podcasts.length - 1];
    expect(fs.readFileSync(path.join(AUDIO_DIR, added.audioFilename), 'utf8')).toBe('mp3');
    await new Promise((res) => setImmediate(res));
    expect(pushService.sendToUsers).toHaveBeenCalledWith(
      [{ _id: ME }],
      expect.objectContaining({
        title: 'Новый подкаст Анны',
        body: 'Голосом',
        data: expect.objectContaining({ type: 'club_podcast', clubMonthId: CLUB }),
      }),
      'newAudio'
    );
  });

  test('не аудио — 400, без названия — 400', async () => {
    const r1 = await call(
      'POST',
      `/api/admin/club/${CLUB}/podcasts`,
      ADMIN,
      audioForm('doc.pdf', 'application/pdf', { title: 'X' })
    );
    expect(r1.status).toBe(400);
    const r2 = await call(
      'POST',
      `/api/admin/club/${CLUB}/podcasts`,
      ADMIN,
      audioForm('a.mp3', 'audio/mpeg')
    );
    expect(r2.status).toBe(400);
  });

  test('переименование и удаление', async () => {
    const r1 = await call('PATCH', `/api/admin/club/${CLUB}/podcasts/${P_OLD}`, ADMIN, { title: 'Неделя 1' });
    expect(r1.status).toBe(200);
    expect(clubDoc.podcasts.find((p) => p._id === P_OLD).title).toBe('Неделя 1');

    const r2 = await call('DELETE', `/api/admin/club/${CLUB}/podcasts/${P_OLD}`, ADMIN);
    expect(r2.status).toBe(200);
    expect(clubDoc.podcasts.map((p) => p._id)).toEqual([P_NEW]);
  });
});

describe('отложенная публикация (PS)', () => {
  const MSK_NEXT_WEEK = () => new Date(Date.now() + 7 * 24 * 3600 * 1000);

  test('запланированного подкаста нет в клубе и нет ссылки на аудио', async () => {
    withScheduled = true;
    clubDoc = makeClubDoc();
    const r = await call('GET', `/api/club/${CLUB}`, ME);
    expect(r.status).toBe(200);
    expect(r.body.data.club.podcasts.map((p) => p.id)).toEqual([P_NEW, P_OLD]);
    const a = await call('GET', `/api/club/${CLUB}/podcasts/${P_SCHED}/audio`, ME);
    expect(a.status).toBe(404);
  });

  test('загрузка с publishAt в будущем: время сохранено, пуша сейчас нет, pushPending', async () => {
    const at = MSK_NEXT_WEEK();
    at.setUTCHours(12, 0, 0, 0); // 15:00 МСК
    const r = await call(
      'POST',
      `/api/admin/club/${CLUB}/podcasts`,
      ADMIN,
      audioForm('p.mp3', 'audio/mpeg', { title: 'Вперёд', notify: 'true', publishAt: at.toISOString() })
    );
    expect(r.status).toBe(200);
    const added = clubDoc.podcasts[clubDoc.podcasts.length - 1];
    expect(new Date(added.publishedAt).toISOString()).toBe(at.toISOString());
    expect(added.pushPending).toBe(true);
    await new Promise((res) => setImmediate(res));
    expect(pushService.sendToUsers).not.toHaveBeenCalled();
    const row = r.body.data.club.podcasts.find((p) => p.title === 'Вперёд');
    expect(row).toEqual(expect.objectContaining({ scheduled: true, pushPending: true }));
  });

  test('несколько подкастов на разные даты', async () => {
    const d1 = MSK_NEXT_WEEK();
    const d2 = new Date(d1.getTime() + 24 * 3600 * 1000);
    await call('POST', `/api/admin/club/${CLUB}/podcasts`, ADMIN,
      audioForm('a.mp3', 'audio/mpeg', { title: 'Первый', publishAt: d1.toISOString() }));
    await call('POST', `/api/admin/club/${CLUB}/podcasts`, ADMIN,
      audioForm('b.mp3', 'audio/mpeg', { title: 'Второй', publishAt: d2.toISOString() }));
    const planned = clubDoc.podcasts.filter((p) => new Date(p.publishedAt) > new Date());
    expect(planned.map((p) => p.title)).toEqual(['Первый', 'Второй']);
    expect(planned.every((p) => p.pushPending === false)).toBe(true);
  });

  test('время в прошлом — публикуется сразу с пушем; дальше 120 дней и мусор — 400', async () => {
    const r1 = await call('POST', `/api/admin/club/${CLUB}/podcasts`, ADMIN,
      audioForm('a.mp3', 'audio/mpeg', { title: 'Старое', notify: 'true', publishAt: '2020-01-01T12:00:00.000Z' }));
    expect(r1.status).toBe(200);
    const added = clubDoc.podcasts[clubDoc.podcasts.length - 1];
    expect(new Date(added.publishedAt).getTime()).toBeLessThanOrEqual(Date.now());
    expect(added.pushPending).toBe(false);
    await new Promise((res) => setImmediate(res));
    expect(pushService.sendToUsers).toHaveBeenCalledTimes(1);

    const far = new Date(Date.now() + 200 * 24 * 3600 * 1000).toISOString();
    const r2 = await call('POST', `/api/admin/club/${CLUB}/podcasts`, ADMIN,
      audioForm('a.mp3', 'audio/mpeg', { title: 'Далеко', publishAt: far }));
    expect(r2.status).toBe(400);
    const r3 = await call('POST', `/api/admin/club/${CLUB}/podcasts`, ADMIN,
      audioForm('a.mp3', 'audio/mpeg', { title: 'Мусор', publishAt: 'завтра' }));
    expect(r3.status).toBe(400);
  });

  test('перенос времени и «Опубликовать сейчас» (пуш сразу)', async () => {
    withScheduled = true;
    clubDoc = makeClubDoc();
    const later = new Date(Date.now() + 10 * 24 * 3600 * 1000);
    const r1 = await call('PATCH', `/api/admin/club/${CLUB}/podcasts/${P_SCHED}`, ADMIN, { publishAt: later.toISOString() });
    expect(r1.status).toBe(200);
    const sched = clubDoc.podcasts.find((p) => p._id === P_SCHED);
    expect(sched.publishedAt.toISOString()).toBe(later.toISOString());
    expect(sched.pushPending).toBe(true);
    expect(pushService.sendToUsers).not.toHaveBeenCalled();

    const r2 = await call('PATCH', `/api/admin/club/${CLUB}/podcasts/${P_SCHED}`, ADMIN, { publishNow: true });
    expect(r2.status).toBe(200);
    expect(sched.publishedAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(sched.pushPending).toBe(false);
    expect(sched.pushSentAt).toBeInstanceOf(Date);
    await new Promise((res) => setImmediate(res));
    expect(pushService.sendToUsers).toHaveBeenCalledTimes(1);
  });

  test('у опубликованного время не меняется — 400; пустой PATCH — 400', async () => {
    const r1 = await call('PATCH', `/api/admin/club/${CLUB}/podcasts/${P_OLD}`, ADMIN, {
      publishAt: new Date(Date.now() + 86400000).toISOString(),
    });
    expect(r1.status).toBe(400);
    const r2 = await call('PATCH', `/api/admin/club/${CLUB}/podcasts/${P_OLD}`, ADMIN, {});
    expect(r2.status).toBe(400);
  });
});
