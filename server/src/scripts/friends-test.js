/**
 * Проверка подписок на проде с тестовой «Марией» (FP 06.12.2026; 19.12.2026 —
 * подписки как в Instagram вместо друзей).
 * Запуск из папки server: node src/scripts/friends-test.js status|reset|follow|unfollow|remove
 *   reset    — убрать подписки и уведомления между тобой и Марией, заполнить её профиль
 *   follow   — Мария подписывается на тебя (через API, как с телефона)
 *   unfollow — Мария отписывается от тебя
 *   remove   — Мария убирает тебя из своих подписчиц
 * Трогает только два аккаунта ниже. Марию удалить после проверки.
 */
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const config = require('../config');
const User = require('../models/User');
const Follow = require('../models/Follow');
const Notification = require('../models/Notification');
const Quote = require('../models/Quote');
const Book = require('../models/Book');

const ME = 'g.ahmeteli@gmail.com';
const MARIA = 'friend-test@chitatel.app';
const API = `http://127.0.0.1:${config.port}/api`;

async function api(method, path, body, userId) {
  const token = jwt.sign({ userId: String(userId) }, config.jwt.secret, { expiresIn: '5m' });
  const r = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json() };
}

(async () => {
  const cmd = process.argv[2] || 'status';
  await mongoose.connect(config.mongoUri);
  const me = await User.findOne({ email: ME });
  const maria = await User.findOne({ email: MARIA });
  if (!me || !maria) throw new Error(`нет аккаунта: ${!me ? ME : MARIA}`);
  const pair = { $or: [{ followerId: me._id, followingId: maria._id }, { followerId: maria._id, followingId: me._id }] };

  if (cmd === 'reset') {
    const f = await Follow.deleteMany(pair);
    const n = await Notification.deleteMany({
      userId: { $in: [me._id, maria._id] },
      type: { $in: ['friend_request', 'friend_accepted', 'new_follower'] },
      'data.userId': { $in: [String(me._id), String(maria._id), me._id, maria._id] },
    });
    maria.name = 'Мария';
    maria.bio = 'Читаю медленно и с карандашом. Люблю Толстого и Чехова';
    maria.city = 'Тбилиси';
    maria.showCity = true;
    await maria.save();
    await Quote.deleteMany({ userId: maria._id });
    const book = await Book.findOne({ isPublished: true, coverImageUrl: { $nin: [null, ''] } });
    await Quote.create([
      { userId: maria._id, text: 'Все счастливые семьи похожи друг на друга, каждая несчастливая семья несчастлива по-своему.', author: 'Лев Толстой', bookTitle: 'Анна Каренина', isPublic: true },
      ...(book ? [{ userId: maria._id, text: 'Эта мысль из разбора осталась со мной надолго.', author: book.author, bookTitle: book.title, bookId: book._id, isPublic: true }] : []),
    ]);
    console.log(`сброшено: подписок ${f.deletedCount}, уведомлений ${n.deletedCount}; Мария: город, о себе, цитат ${book ? 2 : 1}`);
  } else if (cmd === 'follow') {
    const r = await api('POST', '/follows', { userId: String(me._id) }, maria._id);
    console.log('Мария подписалась:', r.status, JSON.stringify(r.body.data || r.body));
  } else if (cmd === 'unfollow') {
    const r = await api('DELETE', `/follows/${me._id}`, null, maria._id);
    console.log('Мария отписалась:', r.status, JSON.stringify(r.body.data || r.body));
  } else if (cmd === 'remove') {
    const r = await api('DELETE', `/follows/followers/${me._id}`, null, maria._id);
    console.log('Мария убрала тебя из подписчиц:', r.status, JSON.stringify(r.body.data || r.body));
  }

  const rows = await Follow.find(pair).lean();
  const mariaFollows = rows.some((r) => String(r.followerId) === String(maria._id));
  const iFollow = rows.some((r) => String(r.followerId) === String(me._id));
  console.log(`сейчас: Мария ${mariaFollows ? '' : 'не '}подписана на тебя, ты ${iFollow ? '' : 'не '}подписан на Марию`);
  await mongoose.disconnect();
})().catch(async (e) => { console.error('ОШИБКА:', e.message); await mongoose.disconnect(); process.exit(1); });
