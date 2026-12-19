/**
 * Разовый перенос друзей в подписки (19.12.2026, подписки как в Instagram
 * вместо взаимных друзей).
 *
 * Использование:
 *   cd server
 *   node src/scripts/friends-to-follows.js           — сухой прогон: только печать
 *   node src/scripts/friends-to-follows.js --apply   — записать в базу
 *
 * Что делает:
 *   - друзья (Friendship accepted) → подписаны друг на друга (две подписки);
 *   - заявка без ответа (pending) → отправившая подписана на ту, кому отправила
 *     (как если бы она нажала «Подписаться»).
 * Время подписки — время дружбы (acceptedAt) или заявки. Новых уведомлений
 * нет. Старые уведомления в ленте переписываются под подписки, чтобы в новом
 * приложении не висели «Заявка в друзья» с кнопками:
 *   «Заявка в друзья: X хочет добавить вас в друзья» и «Новый друг: Вы теперь
 *   друзья с X» → «Новая подписчица: X подписалась на вас» (тип new_follower).
 * Записи Friendship не удаляются. Идемпотентно: существующие подписки не
 * трогаются, повторный запуск ничего не добавляет.
 */

const mongoose = require('mongoose');
const config = require('../config');
const Friendship = require('../models/Friendship');
const Follow = require('../models/Follow');
const Notification = require('../models/Notification');

/** Какие подписки получаются из одной записи Friendship. Чистая функция. */
function followsOf(f) {
  const at = f.acceptedAt || f.createdAt || new Date();
  if (f.status === 'accepted') {
    return [
      { followerId: String(f.requesterId), followingId: String(f.addresseeId), at },
      { followerId: String(f.addresseeId), followingId: String(f.requesterId), at },
    ];
  }
  if (f.status === 'pending') {
    return [{ followerId: String(f.requesterId), followingId: String(f.addresseeId), at: f.createdAt || at }];
  }
  return [];
}

/** Новый текст старого уведомления о дружбе. Чистая функция. */
function followerText(n) {
  const body = String(n.body || '');
  let name = '';
  if (n.type === 'friend_request') {name = body.replace(/\s*хочет добавить вас в друзья\s*$/u, '');}
  if (n.type === 'friend_accepted') {name = body.replace(/^Вы теперь друзья с\s*/u, '');}
  name = name.trim() || 'Участница';
  return { type: 'new_follower', title: 'Новая подписчица', body: `${name} подписалась на вас` };
}

async function run({ apply }) {
  console.log(`=== Друзья → подписки (${apply ? 'ЗАПИСЬ' : 'сухой прогон, без записи'}) ===`);
  await mongoose.connect(config.mongoUri);

  const rows = await Friendship.find({}).lean();
  const wanted = rows.flatMap(followsOf).filter((x) => x.followerId !== x.followingId);
  const existing = await Follow.find({}).select('followerId followingId').lean();
  const have = new Set(existing.map((e) => `${e.followerId}>${e.followingId}`));

  let accepted = 0;
  let pending = 0;
  for (const f of rows) {
    if (f.status === 'accepted') {accepted += 1;}
    if (f.status === 'pending') {pending += 1;}
  }
  let added = 0;
  let skipped = 0;
  for (const w of wanted) {
    const key = `${w.followerId}>${w.followingId}`;
    if (have.has(key)) {skipped += 1; continue;}
    have.add(key);
    added += 1;
    if (apply) {
      await Follow.updateOne(
        { followerId: w.followerId, followingId: w.followingId },
        { $setOnInsert: { followerId: w.followerId, followingId: w.followingId, createdAt: w.at, updatedAt: w.at } },
        { upsert: true, timestamps: false }
      );
    }
  }

  const oldNotes = await Notification.find({ type: { $in: ['friend_request', 'friend_accepted'] } })
    .select('type body')
    .lean();
  if (apply) {
    for (const n of oldNotes) {
      await Notification.updateOne({ _id: n._id }, { $set: followerText(n) });
    }
  }

  console.log(`друзей: ${accepted}, заявок без ответа: ${pending}`);
  console.log(`уведомлений о дружбе ${apply ? 'переписано' : 'будет переписано'}: ${oldNotes.length}`);
  console.log(`подписок ${apply ? 'добавлено' : 'будет добавлено'}: ${added}, уже были: ${skipped}`);
  if (!apply) {console.log('Чтобы записать, запустите с --apply');}
  await mongoose.disconnect();
}

if (require.main === module) {
  run({ apply: process.argv.includes('--apply') }).catch(async (err) => {
    console.error('ОШИБКА:', err.message);
    try { await mongoose.disconnect(); } catch (_) { /* уже отключены */ }
    process.exit(1);
  });
}

module.exports = { followsOf, followerText };
