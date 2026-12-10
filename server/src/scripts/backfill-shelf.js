/**
 * Разовая миграция полки по существующему прогрессу (UPDATES-PLAN G3,
 * 10.12.2026).
 *
 * Использование:
 *   cd server
 *   node src/scripts/backfill-shelf.js           — сухой прогон: только печать
 *   node src/scripts/backfill-shelf.js --apply   — записать в базу
 *
 * Что делает: по каждой записи Progress (разбор начат) кладёт разбор на полку
 * так же, как это делает POST /api/progress после деплоя:
 *   - дослушан (isBookCompleted — все части; клубный разбор текущего месяца
 *     не считается) → «Прочитала», иначе → «Читаю», источник 'auto';
 *   - если запись уже есть: авто-«Читаю» у дослушанного → «Прочитала»;
 *     переложенное или убранное участницей не трогается.
 * Пропускает удалённые аккаунты и снятые с публикации/удалённые разборы.
 * Купленные, но не начатые разборы не добавляются (решение плана G3).
 *
 * Идемпотентно: повторный запуск ничего не меняет.
 */

const mongoose = require('mongoose');
const config = require('../config');
const User = require('../models/User');
const Book = require('../models/Book');
const Progress = require('../models/Progress');
const ShelfItem = require('../models/ShelfItem');
const { isBookCompleted } = require('../services/shelf.service');

/**
 * Что сделать с одной записью прогресса. Чистая функция — покрыта тестами.
 * @returns {'create'|'upgrade'|'skip'} и статус для create.
 */
function planOne(progress, book, existing, now = new Date()) {
  if (!book || !book.isPublished) {return { action: 'skip', reason: 'book' };}
  const done = isBookCompleted(book, (progress.listenedPartNumbers || []).length, now);
  const status = done ? 'read' : 'reading';
  if (!existing) {return { action: 'create', status };}
  if (
    done &&
    existing.source === 'auto' &&
    !existing.removedAt &&
    existing.status === 'reading'
  ) {
    return { action: 'upgrade', status: 'read' };
  }
  return { action: 'skip', reason: 'exists' };
}

async function run({ apply }) {
  console.log(`=== Полка из прогресса (${apply ? 'ЗАПИСЬ' : 'сухой прогон, без записи'}) ===`);
  await mongoose.connect(config.mongoUri);
  const now = new Date();

  const progresses = await Progress.find({})
    .select('userId bookId listenedPartNumbers')
    .lean();
  const userIds = [...new Set(progresses.map((p) => String(p.userId)))];
  const bookIds = [...new Set(progresses.map((p) => String(p.bookId)))];

  const deleted = new Set(
    (await User.find({ _id: { $in: userIds }, isDeleted: true }).select('_id').lean())
      .map((u) => String(u._id))
  );
  const books = await Book.find({ _id: { $in: bookIds } })
    .select('title parts isPartOfClub clubMonth isPublished')
    .lean();
  const bookById = new Map(books.map((b) => [String(b._id), b]));
  const items = await ShelfItem.find({ bookId: { $ne: null } })
    .select('userId bookId status source removedAt')
    .lean();
  const itemByKey = new Map(items.map((i) => [`${i.userId}:${i.bookId}`, i]));

  const stats = { create: 0, upgrade: 0, skip: 0, deletedUser: 0 };
  for (const p of progresses) {
    if (deleted.has(String(p.userId))) {
      stats.deletedUser += 1;
      continue;
    }
    const book = bookById.get(String(p.bookId));
    const existing = itemByKey.get(`${p.userId}:${p.bookId}`);
    const plan = planOne(p, book, existing, now);
    stats[plan.action] += 1;
    if (plan.action === 'skip') {continue;}

    console.log(
      `  ${plan.action === 'create' ? '+' : '↑'} ${p.userId}  «${book.title}» → ${plan.status}`
    );
    if (!apply) {continue;}
    if (plan.action === 'create') {
      // eslint-disable-next-line no-await-in-loop
      await ShelfItem.updateOne(
        { userId: p.userId, bookId: p.bookId },
        { $setOnInsert: { userId: p.userId, bookId: p.bookId, status: plan.status, source: 'auto', removedAt: null } },
        { upsert: true }
      );
    } else {
      // eslint-disable-next-line no-await-in-loop
      await ShelfItem.updateOne(
        { _id: existing._id, source: 'auto', removedAt: null, status: 'reading' },
        { $set: { status: 'read' } }
      );
    }
  }

  console.log(
    `\nЗаписей прогресса: ${progresses.length}. Добавить: ${stats.create}, ` +
      `перевести в «Прочитала»: ${stats.upgrade}, пропущено: ${stats.skip}, ` +
      `удалённых аккаунтов: ${stats.deletedUser}.`
  );
  if (!apply) {console.log('Сухой прогон — в базе ничего не изменено. Записать: --apply');}
  await mongoose.disconnect();
}

if (require.main === module) {
  run({ apply: process.argv.includes('--apply') })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Ошибка:', err);
      mongoose.disconnect().finally(() => process.exit(1));
    });
}

module.exports = { planOne };
