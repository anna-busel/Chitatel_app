/**
 * Загрузка аудио-части разбора в админке (07.12.2026).
 *
 * POST /api/admin/catalog/:id/audio:
 * - mp3 / m4a / wav кладутся как есть, ffmpeg не вызывается;
 * - ogg / opus (голосовые и записи из Telegram) переводятся ffmpeg в mp3,
 *   часть сохраняется как part-N.mp3; браузер может прислать для .ogg
 *   пустой mime или application/octet-stream — решает расширение;
 * - ошибка ffmpeg — понятная 400, часть не добавляется;
 * - чужой формат — 400.
 *
 * БД не нужна: модели подменены jest.mock, ffmpeg/ffprobe — mock execFile.
 */

const os = require('os');
const path = require('path');
const fs = require('fs');

const AUDIO_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-audio-test-'));
process.env.AUDIO_BASE_PATH = AUDIO_DIR;

jest.mock('child_process', () => {
  const actual = jest.requireActual('child_process');
  const { promisify } = jest.requireActual('util');
  const run = (cmd, args) => {
    if (cmd === 'ffprobe') {return { stdout: '1265.4\n', stderr: '' };}
    if (cmd === 'ffmpeg') {
      if (global.__ffmpegFails) {throw new Error('ffmpeg failed');}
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
jest.mock('../src/models/User', () => ({ findById: jest.fn(), find: jest.fn() }));
jest.mock('../src/models/Book', () => ({ findById: jest.fn() }));
jest.mock('../src/models/ClubMonth', () => ({ findById: jest.fn() }));
jest.mock('../src/models/Package', () => ({ find: jest.fn() }));
jest.mock('../src/services/image.service', () => ({ MAX_FILE_SIZE_BYTES: 1024 }));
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
const Book = require('../src/models/Book');
const adminCatalogRoutes = require('../src/routes/admin-catalog');
const { errorHandler } = require('../src/middleware/error');

const ADMIN = '64a000000000000000000009';
const BOOK = '64b000000000000000000001';

function chain(value) {
  const q = {
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
  };
  ['populate', 'sort', 'skip', 'limit', 'select', 'lean'].forEach((m) => {
    q[m] = jest.fn(() => q);
  });
  return q;
}

let bookDoc;
function makeBookDoc() {
  const d = {
    _id: BOOK,
    title: 'Подстрочник',
    author: 'Лилианна Лунгина',
    bookSlug: 'podstrochnik',
    isFree: false,
    // Клубный разбор: превью не режется, ffmpeg вызывается только для перевода.
    isPartOfClub: true,
    parts: [],
    tags: [],
  };
  d.save = jest.fn().mockResolvedValue(d);
  return d;
}

let server;
let baseUrl;

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/admin/catalog', adminCatalogRoutes);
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
  execFile.mock.calls.length = 0;
  global.__ffmpegFails = false;
  bookDoc = makeBookDoc();
  User.findById.mockImplementation(() => chain({ role: 'admin' }));
  Book.findById.mockImplementation((id) => (String(id) === BOOK ? bookDoc : null));
});

function audioForm(name, type, extra = {}) {
  const fd = new FormData();
  fd.append('audio', new Blob(['audio-bytes'], { type }), name);
  fd.append('partNumber', '1');
  Object.entries(extra).forEach(([k, v]) => fd.append(k, v));
  return fd;
}

async function upload(fd) {
  const res = await fetch(`${baseUrl}/api/admin/catalog/${BOOK}/audio`, {
    method: 'POST',
    headers: { 'x-test-user': ADMIN },
    body: fd,
  });
  return { status: res.status, body: await res.json() };
}

const ffmpegCalls = () => execFile.mock.calls.filter((c) => c[0] === 'ffmpeg');

describe('загрузка части разбора', () => {
  test('mp3 кладётся как есть, без ffmpeg', async () => {
    const r = await upload(audioForm('part1.mp3', 'audio/mpeg'));
    expect(r.status).toBe(200);
    expect(ffmpegCalls()).toHaveLength(0);
    expect(bookDoc.parts[0].audioFilename).toBe('podstrochnik/part-1.mp3');
    expect(bookDoc.parts[0].duration).toBe(1265);
    expect(fs.readFileSync(path.join(AUDIO_DIR, 'podstrochnik/part-1.mp3'), 'utf8')).toBe('audio-bytes');
  });

  test('m4a кладётся как есть', async () => {
    const r = await upload(audioForm('part1.m4a', 'audio/x-m4a'));
    expect(r.status).toBe(200);
    expect(ffmpegCalls()).toHaveLength(0);
    expect(bookDoc.parts[0].audioFilename).toBe('podstrochnik/part-1.m4a');
  });

  test('ogg переводится в mp3', async () => {
    const r = await upload(audioForm('voice.ogg', 'audio/ogg', { title: 'Часть первая' }));
    expect(r.status).toBe(200);
    const ff = ffmpegCalls();
    expect(ff).toHaveLength(1);
    expect(ff[0][1]).toEqual(expect.arrayContaining(['-c:a', 'libmp3lame', '-f', 'mp3']));
    expect(bookDoc.parts[0].audioFilename).toBe('podstrochnik/part-1.mp3');
    expect(bookDoc.parts[0].title).toBe('Часть первая');
    expect(fs.readFileSync(path.join(AUDIO_DIR, 'podstrochnik/part-1.mp3'), 'utf8')).toBe('mp3');
    expect(fs.existsSync(path.join(AUDIO_DIR, 'podstrochnik/part-1.mp3.tmp'))).toBe(false);
  });

  test('opus без mime (octet-stream) — по расширению, тоже в mp3', async () => {
    const r = await upload(audioForm('audio_2026-12-07.opus', 'application/octet-stream'));
    expect(r.status).toBe(200);
    expect(ffmpegCalls()).toHaveLength(1);
    expect(bookDoc.parts[0].audioFilename).toBe('podstrochnik/part-1.mp3');
  });

  test('ffmpeg не справился — понятная ошибка, часть не добавлена', async () => {
    global.__ffmpegFails = true;
    const r = await upload(audioForm('broken.ogg', 'audio/ogg'));
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/перевести файл в mp3/);
    expect(bookDoc.parts).toHaveLength(0);
    expect(bookDoc.save).not.toHaveBeenCalled();
  });

  test('чужой формат — 400', async () => {
    const r = await upload(audioForm('notes.txt', 'text/plain'));
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/ogg/);
    expect(bookDoc.parts).toHaveLength(0);
  });
});
