/**
 * Полка (UPDATES-PLAN G1–G4), 10.12.2026; разбор из каталога вручную — 13.12.
 * Три полки: «Читаю» (reading), «Прочитала» (read), «Планирую» (planned).
 * Разборы попадают на полку сами (G3), участница может переложить или убрать;
 * своя книга — с фото, только после правил сообщества (A3); всё стирается
 * вместе с аккаунтом (A4).
 *
 * Переписано 14.12.2026: прежняя версия файла пропала вместе с рабочей копией.
 * БД не нужна: ShelfItem, Book и User — простые хранилища в памяти ниже.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

global.__SHELF_TMP__ = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-test-'));

jest.mock('../src/config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/middleware/auth', () => ({
  requireAuth: (req, _res, next) => {
    req.user = { userId: req.headers['x-test-user'] };
    next();
  },
}));
jest.mock('../src/services/image.service', () => {
  const p = require('path');
  let n = 0;
  return {
    MAX_FILE_SIZE_BYTES: 1024 * 1024,
    absoluteImagePath: (rel) => p.join(global.__SHELF_TMP__, rel),
    shelfDir: (userId) => p.join(global.__SHELF_TMP__, 'shelf', String(userId)),
    relativeShelfPath: (userId, file) => p.posix.join('shelf', String(userId), file),
    generateImageFileName: (ext) => { n += 1; return `f${n}.${ext}`; },
    generateImageSignedUrl: (rel) => `https://api.test/img/${rel}?sig=1`,
    normalizeUpload: async ({ buffer, mimetype }) => (mimetype === 'image/jpeg' ? { buffer, ext: 'jpg' } : null),
  };
});

// ---- хранилища в памяти ----
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const query = (value) => {
  const q = {};
  q.select = () => q;
  q.sort = () => q;
  q.lean = () => Promise.resolve(clone(value));
  q.then = (res, rej) => Promise.resolve(clone(value)).then(res, rej);
  return q;
};
const matches = (doc, filter) => Object.entries(filter).every(([k, cond]) => {
  const v = doc[k];
  if (cond && typeof cond === 'object') {
    if ('$ne' in cond) {return (v == null ? null : v) !== cond.$ne;}
    if ('$in' in cond) {return cond.$in.map(String).includes(String(v));}
  }
  if (cond === null) {return v == null;}
  return String(v) === String(cond);
});
global.__SHELF_MATCH__ = matches;

jest.mock('../src/models/ShelfItem', () => {
  const store = [];
  let seq = 0;
  const newId = () => { seq += 1; return `64b${String(seq).padStart(21, '0')}`; };
  const M = global.__SHELF_MATCH__;
  const apply = (doc, update) => {
    Object.assign(doc, (update && update.$set) || {});
    doc.updatedAt = new Date(Date.now() + store.indexOf(doc)).toISOString();
  };
  const insert = (data) => {
    const doc = {
      _id: newId(), bookId: null, customTitle: '', customAuthor: '', photoStoragePath: null,
      source: 'manual', removedAt: null, createdAt: new Date().toISOString(), ...data,
    };
    store.push(doc);
    doc.updatedAt = doc.createdAt;
    return doc;
  };
  return {
    __store: store,
    updateOne: jest.fn(async (filter, update, opts = {}) => {
      const doc = store.find((d) => M(d, filter));
      if (doc) { apply(doc, update); return { matchedCount: 1 }; }
      if (opts.upsert) { insert({ ...(update.$setOnInsert || {}), ...(update.$set || {}) }); return { upsertedCount: 1 }; }
      return { matchedCount: 0 };
    }),
    find: jest.fn((filter) => query(store.filter((d) => M(d, filter)).slice().reverse())),
    findOne: jest.fn((filter) => query(store.find((d) => M(d, filter)) || null)),
    findOneAndUpdate: jest.fn((filter, update, opts = {}) => {
      let doc = store.find((d) => M(d, filter));
      if (doc) {apply(doc, update);} else if (opts.upsert) {
        doc = insert({ ...(update.$setOnInsert || {}), ...(update.$set || {}) });
      }
      return query(doc || null);
    }),
    create: jest.fn(async (data) => {
      const doc = insert(data);
      return { ...clone(doc), toObject() { return clone(doc); } };
    }),
    deleteOne: jest.fn(async (filter) => {
      const i = store.findIndex((d) => M(d, filter));
      if (i >= 0) {store.splice(i, 1);}
    }),
    deleteMany: jest.fn(async (filter) => {
      for (let i = store.length - 1; i >= 0; i -= 1) {if (M(store[i], filter)) {store.splice(i, 1);}}
    }),
  };
});

global.__SHELF_BOOKS__ = [
  { _id: '64c000000000000000000001', title: 'Анна Каренина', author: 'Толстой', coverImageUrl: 'asset://ak.png', coverGradientColors: ['#111'], coverLabel: 'АК', isPublished: true },
  { _id: '64c000000000000000000002', title: 'Снятый разбор', author: '—', isPublished: false },
];
jest.mock('../src/models/Book', () => ({
  find: jest.fn((filter) => query(global.__SHELF_BOOKS__.filter((b) => global.__SHELF_MATCH__(b, filter)))),
  findOne: jest.fn((filter) => query(global.__SHELF_BOOKS__.find((b) => global.__SHELF_MATCH__(b, filter)) || null)),
}));

const USERS = new Map();
global.__SHELF_USERS__ = USERS;
jest.mock('../src/models/User', () => ({
  findById: jest.fn((id) => query(global.__SHELF_USERS__.get(String(id)) || null)),
}));

const express = require('express');
const ShelfItem = require('../src/models/ShelfItem');
const svc = require('../src/services/shelf.service');
const logger = require('../src/config/logger');
const { errorHandler } = require('../src/middleware/error');

const A = '64a000000000000000000001';
const B = '64a000000000000000000002';
const AK = global.__SHELF_BOOKS__[0]._id;
const HIDDEN = global.__SHELF_BOOKS__[1]._id;
const items = () => ShelfItem.__store;
const touch = (rel) => {
  const abs = path.join(global.__SHELF_TMP__, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, 'jpg');
  return abs;
};

let server;
let baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/shelf', require('../src/routes/shelf'));
  app.use(errorHandler);
  server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => {
  fs.rmSync(global.__SHELF_TMP__, { recursive: true, force: true });
  server.close(done);
});
beforeEach(() => {
  items().length = 0;
  USERS.clear();
  USERS.set(A, { _id: A, ugcRulesAcceptedAt: '2026-12-01T00:00:00Z' });
  USERS.set(B, { _id: B });
  jest.clearAllMocks();
});

async function call(method, p, me, body) {
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  const res = await fetch(baseUrl + p, {
    method,
    headers: { 'x-test-user': me, ...(body && !isForm ? { 'content-type': 'application/json' } : {}) },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
  return { status: res.status, body: await res.json() };
}
function form(fields, file) {
  const f = new FormData();
  Object.entries(fields).forEach(([k, v]) => f.append(k, v));
  if (file) {f.append('photo', new Blob([Buffer.from('jpgdata')], { type: file }), 'book.jpg');}
  return f;
}

/* ------------------------------ сервис ------------------------------ */

describe('дослушанный разбор («Прочитала»)', () => {
  const now = new Date('2026-12-15T10:00:00Z');
  test('все части прослушаны — да; не все или частей нет — нет', () => {
    expect(svc.isBookCompleted({ parts: [1, 2, 3] }, 3, now)).toBe(true);
    expect(svc.isBookCompleted({ parts: [1, 2, 3] }, 2, now)).toBe(false);
    expect(svc.isBookCompleted({ parts: [] }, 0, now)).toBe(false);
    expect(svc.isBookCompleted(null, 5, now)).toBe(false);
  });

  test('клубный разбор текущего месяца дослушанным не считается, прошлого — считается', () => {
    expect(svc.currentClubMonthKey(now)).toBe('2026-12');
    expect(svc.isBookCompleted({ parts: [1], isPartOfClub: true, clubMonth: '2026-12' }, 1, now)).toBe(false);
    expect(svc.isBookCompleted({ parts: [1], isPartOfClub: true, clubMonth: '2026-11' }, 1, now)).toBe(true);
  });
});

describe('автодобавление разборов (G3)', () => {
  test('начала слушать — «Читаю», один раз', async () => {
    await svc.autoShelf(A, AK, 'reading');
    await svc.autoShelf(A, AK, 'reading');
    expect(items()).toHaveLength(1);
    expect(items()[0]).toMatchObject({ userId: A, bookId: AK, status: 'reading', source: 'auto' });
  });

  test('дослушала — авто-запись «Читаю» переходит в «Прочитала»', async () => {
    await svc.autoShelf(A, AK, 'reading');
    await svc.autoShelf(A, AK, 'read');
    expect(items()).toHaveLength(1);
    expect(items()[0].status).toBe('read');
  });

  test('переложенную или убранную участницей запись авто не трогает', async () => {
    items().push({ _id: 'x1', userId: A, bookId: AK, status: 'planned', source: 'manual', removedAt: null });
    await svc.autoShelf(A, AK, 'read');
    expect(items()[0].status).toBe('planned');
    items().length = 0;
    items().push({ _id: 'x2', userId: A, bookId: AK, status: 'reading', source: 'manual', removedAt: '2026-12-10' });
    await svc.autoShelf(A, AK, 'reading');
    expect(items()).toHaveLength(1);
    expect(items()[0].removedAt).toBe('2026-12-10');
  });

  test('ошибка БД не роняет прогресс прослушивания', async () => {
    ShelfItem.updateOne.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000 }));
    await expect(svc.autoShelf(A, AK, 'reading')).resolves.toBeUndefined();
    expect(logger.warn).not.toHaveBeenCalled();
    ShelfItem.updateOne.mockRejectedValueOnce(new Error('down'));
    await expect(svc.autoShelf(A, AK, 'reading')).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('выдача полки', () => {
  test('разбор — из каталога, своя книга — свои поля и фото; снятые и убранные не видны', async () => {
    items().push(
      { _id: 'i1', userId: A, bookId: AK, status: 'read', source: 'auto', removedAt: null },
      { _id: 'i2', userId: A, bookId: HIDDEN, status: 'reading', source: 'auto', removedAt: null },
      { _id: 'i3', userId: A, bookId: null, customTitle: 'Моя книга', customAuthor: 'Я', photoStoragePath: `shelf/${A}/p.jpg`, status: 'planned', removedAt: null },
      { _id: 'i4', userId: A, bookId: AK, status: 'read', removedAt: '2026-12-01' },
      { _id: 'i5', userId: B, bookId: AK, status: 'read', removedAt: null },
    );
    const list = await svc.listShelf(A);
    expect(list.map((i) => i.id).sort()).toEqual(['i1', 'i3']);
    expect(list.find((i) => i.id === 'i1')).toMatchObject({
      bookId: AK, title: 'Анна Каренина', author: 'Толстой', status: 'read', source: 'auto', photoUrl: null,
      cover: { imageUrl: 'asset://ak.png', gradientColors: ['#111'], label: 'АК' },
    });
    expect(list.find((i) => i.id === 'i3')).toMatchObject({
      bookId: null, title: 'Моя книга', author: 'Я', cover: null, source: 'manual',
      photoUrl: `https://api.test/img/shelf/${A}/p.jpg?sig=1`,
    });
  });

  test('удаление аккаунта стирает записи и фото только этой участницы', async () => {
    const abs = touch(`shelf/${A}/p.jpg`);
    items().push(
      { _id: 'i1', userId: A, bookId: null, photoStoragePath: `shelf/${A}/p.jpg`, status: 'read', removedAt: null },
      { _id: 'i2', userId: A, bookId: AK, status: 'read', removedAt: '2026-12-01' },
      { _id: 'i3', userId: B, bookId: AK, status: 'read', removedAt: null },
    );
    await svc.deleteUserShelf(A);
    expect(fs.existsSync(abs)).toBe(false);
    expect(fs.existsSync(path.join(global.__SHELF_TMP__, 'shelf', A))).toBe(false);
    expect(items().map((i) => i._id)).toEqual(['i3']);
  });
});

/* ------------------------------ маршруты ------------------------------ */

describe('GET/POST /api/shelf — своя книга', () => {
  test('моя полка', async () => {
    items().push({ _id: 'i1', userId: A, bookId: AK, status: 'reading', source: 'auto', removedAt: null });
    const r = await call('GET', '/api/shelf', A);
    expect(r.status).toBe(200);
    expect(r.body.data.items).toHaveLength(1);
  });

  test('своя книга с фото — 201, файл сохранён, фото по ссылке', async () => {
    const r = await call('POST', '/api/shelf', A, form({ title: '  Мастер и Маргарита ', author: 'Булгаков', status: 'read' }, 'image/jpeg'));
    expect(r.status).toBe(201);
    const it = r.body.data.item;
    expect(it).toMatchObject({ title: 'Мастер и Маргарита', author: 'Булгаков', status: 'read', source: 'manual', bookId: null });
    expect(it.photoUrl).toMatch(new RegExp(`^https://api.test/img/shelf/${A}/f\\d+\\.jpg`));
    const rel = items()[0].photoStoragePath;
    expect(fs.existsSync(path.join(global.__SHELF_TMP__, rel))).toBe(true);
  });

  test('без фото тоже можно; без названия или полки — 400', async () => {
    expect((await call('POST', '/api/shelf', A, form({ title: 'Идиот', status: 'planned' }))).status).toBe(201);
    expect(items()[0].photoStoragePath).toBeNull();
    expect((await call('POST', '/api/shelf', A, form({ title: '  ', status: 'read' }))).status).toBe(400);
    expect((await call('POST', '/api/shelf', A, form({ title: 'Идиот', status: 'finished' }))).status).toBe(400);
  });

  test('не картинка — 400, запись не создаётся', async () => {
    const r = await call('POST', '/api/shelf', A, form({ title: 'Идиот', status: 'read' }, 'application/pdf'));
    expect(r.status).toBe(400);
    expect(items()).toHaveLength(0);
  });

  test('без правил сообщества — 403 UGC_RULES_REQUIRED, заблокированной — 403', async () => {
    let r = await call('POST', '/api/shelf', B, form({ title: 'Идиот', status: 'read' }));
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('UGC_RULES_REQUIRED');
    USERS.get(A).isBanned = true;
    r = await call('POST', '/api/shelf', A, form({ title: 'Идиот', status: 'read' }));
    expect(r.status).toBe(403);
    expect(items()).toHaveLength(0);
  });
});

describe('POST /api/shelf/books — разбор из приложения (13.12)', () => {
  test('добавляет разбор вручную, правила сообщества не нужны', async () => {
    const r = await call('POST', '/api/shelf/books', B, { bookId: AK, status: 'planned' });
    expect(r.status).toBe(201);
    expect(r.body.data.item).toMatchObject({ bookId: AK, title: 'Анна Каренина', status: 'planned', source: 'manual' });
  });

  test('уже на полке — перекладывает; убранный раньше — возвращает', async () => {
    items().push({ _id: 'i1', userId: A, bookId: AK, status: 'reading', source: 'auto', removedAt: null });
    await call('POST', '/api/shelf/books', A, { bookId: AK, status: 'read' });
    expect(items()).toHaveLength(1);
    expect(items()[0]).toMatchObject({ status: 'read', source: 'manual' });
    items()[0].removedAt = '2026-12-10';
    await call('POST', '/api/shelf/books', A, { bookId: AK, status: 'planned' });
    expect(items()).toHaveLength(1);
    expect(items()[0]).toMatchObject({ status: 'planned', removedAt: null });
  });

  test('снятый с публикации или неизвестный разбор — 404', async () => {
    expect((await call('POST', '/api/shelf/books', A, { bookId: HIDDEN, status: 'read' })).status).toBe(404);
    expect((await call('POST', '/api/shelf/books', A, { bookId: 'не-id', status: 'read' })).status).toBe(404);
    expect(items()).toHaveLength(0);
  });
});

describe('PATCH и DELETE /api/shelf/:id', () => {
  test('переложить свою — полка меняется, запись становится ручной; чужую — 404', async () => {
    items().push({ _id: '64b000000000000000000001', userId: A, bookId: AK, status: 'reading', source: 'auto', removedAt: null });
    const r = await call('PATCH', '/api/shelf/64b000000000000000000001', A, { status: 'read' });
    expect(r.status).toBe(200);
    expect(items()[0]).toMatchObject({ status: 'read', source: 'manual' });
    expect((await call('PATCH', '/api/shelf/64b000000000000000000001', B, { status: 'planned' })).status).toBe(404);
    expect((await call('PATCH', '/api/shelf/64b000000000000000000001', A, { status: 'x' })).status).toBe(400);
    expect((await call('PATCH', '/api/shelf/bad', A, { status: 'read' })).status).toBe(404);
  });

  test('убрать разбор — пропадает с полки, но авто его не возвращает', async () => {
    items().push({ _id: '64b000000000000000000002', userId: A, bookId: AK, status: 'reading', source: 'auto', removedAt: null });
    const r = await call('DELETE', '/api/shelf/64b000000000000000000002', A);
    expect(r.body.data).toEqual({ deleted: true, id: '64b000000000000000000002' });
    expect(items()[0].removedAt).not.toBeNull();
    await svc.autoShelf(A, AK, 'read');
    expect(await svc.listShelf(A)).toEqual([]);
  });

  test('убрать свою книгу — запись и фото удаляются; чужую — 404', async () => {
    const abs = touch(`shelf/${A}/own.jpg`);
    items().push({ _id: '64b000000000000000000003', userId: A, bookId: null, customTitle: 'Своя', photoStoragePath: `shelf/${A}/own.jpg`, status: 'read', removedAt: null });
    expect((await call('DELETE', '/api/shelf/64b000000000000000000003', B)).status).toBe(404);
    expect((await call('DELETE', '/api/shelf/64b000000000000000000003', A)).status).toBe(200);
    expect(items()).toHaveLength(0);
    expect(fs.existsSync(abs)).toBe(false);
  });
});
