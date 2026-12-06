/**
 * Проверка друзей на проде с тестовой «Марией» (FP, 06.12.2026).
 * Запуск из папки server: node src/scripts/friends-test.js status|reset|send|accept|remove
 *   reset  — убрать дружбу и уведомления между тобой и Марией, заполнить её профиль
 *   send   — Мария отправляет тебе заявку (через API, как с телефона)
 *   accept — Мария принимает твою заявку
 *   remove — Мария удаляет тебя из друзей / отзывает заявку
 * Трогает только два аккаунта ниже. Марию удалить после проверки.
 */
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const config = require('../config');
const User = require('../models/User');
const Friendship = require('../models/Friendship');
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
  const pairKey = Friendship.pairKeyOf(me._id, maria._id);

  if (cmd === 'reset') {
    const f = await Friendship.deleteMany({ pairKey });
    const n = await Notification.deleteMany({
      userId: { $in: [me._id, maria._id] },
      type: { $in: ['friend_request', 'friend_accepted'] },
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
    console.log(`сброшено: дружба ${f.deletedCount}, уведомлений ${n.deletedCount}; Мария: город, о себе, цитат ${book ? 2 : 1}`);
  } else if (cmd === 'send') {
    const r = await api('POST', '/friends/requests', { userId: String(me._id) }, maria._id);
    console.log('Мария отправила заявку:', r.status, JSON.stringify(r.body.data || r.body));
  } else if (cmd === 'accept') {
    const list = await api('GET', '/friends/requests', null, maria._id);
    const rq = (list.body.data.requests || []).find((x) => x.from && x.from.id === String(me._id));
    if (!rq) { console.log('у Марии нет заявки от тебя'); } else {
      const r = await api('POST', `/friends/requests/${rq.id}/accept`, null, maria._id);
      console.log('Мария приняла заявку:', r.status, JSON.stringify(r.body.data || r.body));
    }
  } else if (cmd === 'remove') {
    const r = await api('DELETE', `/friends/${me._id}`, null, maria._id);
    console.log('Мария удалила из друзей:', r.status, JSON.stringify(r.body.data || r.body));
  }

  const f = await Friendship.findOne({ pairKey }).lean();
  console.log('сейчас:', f ? `${f.status}, заявку отправил(а) ${String(f.requesterId) === String(me._id) ? 'ты' : 'Мария'}` : 'не друзья, заявок нет');
  await mongoose.disconnect();
})().catch(async (e) => { console.error('ОШИБКА:', e.message); await mongoose.disconnect(); process.exit(1); });
