const mongoose = require('mongoose');
const { AppError } = require('../middleware/error');
const logger = require('../config/logger');
const User = require('../models/User');
const Follow = require('../models/Follow');
const pushService = require('./push.service');
const { emitToUser } = require('../socket');

/**
 * Подписки, как в Instagram (19.12.2026, вместо взаимных друзей F2).
 *
 * - подписаться можно на любую видимую участницу без её согласия, заявок нет;
 * - блокировка в любую сторону запрещает подписку, а сама блокировка
 *   снимает подписки в обе стороны (routes/users.js);
 * - удалённые, забаненные и служебные (staffOnly) — как профиль: «не найден»;
 * - не больше 200 новых подписок в сутки от одного человека (от спама);
 * - новой подписке — уведомление new_follower в ленту и пушем
 *   (pushSettings.friends, переключатель «Подписчики»), не чаще раза в сутки
 *   на одну пару, чтобы «подписалась — отписалась» не заваливало пушами;
 * - открытым приложениям обеих — событие friends:changed (имя прежнее).
 */
const DAILY_LIMIT = 200;
const DAY_MS = 24 * 60 * 60 * 1000;
const PAGE_LIMIT = 50;
const PREVIEW_LIMIT = 3;
const PREVIEW_SCAN = 30;
const PERSON_FIELDS = 'name avatarUrl isDeleted isBanned staffOnly blockedUsers';

const isId = (v) => mongoose.Types.ObjectId.isValid(v) && /^[a-f0-9]{24}$/i.test(String(v));
const sameId = (a, b) => String(a) === String(b);
const blocks = (u, otherId) => ((u && u.blockedUsers) || []).some((id) => sameId(id, otherId));
const person = (u) => ({ id: String(u._id), name: u.name || '', avatarUrl: u.avatarUrl || null });
const hiddenPerson = (u) => !u || u.isDeleted || u.isBanned || u.staffOnly;

/* ------------------------------ уведомления ------------------------------ */

// Пара «кто → на кого» → когда последний раз уведомили. Один процесс (pm2),
// после перезапуска забывается — это не страшно.
const notifiedAt = new Map();

function shouldNotify(fromId, toId, now = Date.now()) {
  const key = `${fromId}>${toId}`;
  const last = notifiedAt.get(key);
  if (last && now - last < DAY_MS) {return false;}
  if (notifiedAt.size > 5000) {
    for (const [k, t] of notifiedAt) {if (now - t >= DAY_MS) {notifiedAt.delete(k);}}
  }
  notifiedAt.set(key, now);
  return true;
}

const followerPush = (from) => ({
  title: 'Новая подписчица',
  body: `${from.name || 'Участница'} подписалась на вас`,
  data: { type: 'new_follower', userId: String(from._id) },
});

function notify(userId, payload) {
  // Ошибка пуша не должна ломать подписку.
  Promise.resolve()
    .then(() => pushService.sendToUser(String(userId), payload, 'friends'))
    .catch((err) => logger.warn('follows: пуш не отправлен', { message: err.message }));
}

/** Открытым приложениям — перечитать подписки (событие с прежним именем). */
function changed(io, ...userIds) {
  for (const id of userIds) {
    try {
      emitToUser(io, id, 'friends:changed', {});
    } catch (err) {
      logger.warn('follows: событие не отправлено', { message: err.message });
    }
  }
}

/* -------------------------------- проверки -------------------------------- */

/**
 * Участница, на которую смотрят или подписываются: как у профиля — удалённые,
 * забаненные, служебные и заблокированные в любую сторону → 404.
 */
async function visibleTarget(meId, targetId) {
  if (!isId(targetId)) {throw new AppError('NOT_FOUND', 'Пользователь не найден', 404);}
  const [me, target] = await Promise.all([
    User.findById(meId).select('name blockedUsers').lean(),
    User.findById(targetId).select(PERSON_FIELDS).lean(),
  ]);
  if (hiddenPerson(target) || blocks(me, targetId) || blocks(target, meId)) {
    throw new AppError('NOT_FOUND', 'Пользователь не найден', 404);
  }
  return { me: me || {}, target };
}

/* -------------------------------- действия -------------------------------- */

/** Подписаться. Повторная подписка ничего не меняет. */
async function follow(meId, targetId, io = null) {
  const me = String(meId);
  const target = String(targetId || '');
  if (!isId(target)) {throw new AppError('VALIDATION_ERROR', 'Неверный id пользователя', 400);}
  if (target === me) {throw new AppError('VALIDATION_ERROR', 'Нельзя подписаться на себя', 400);}
  const { me: meDoc } = await visibleTarget(me, target);

  const existing = await Follow.findOne({ followerId: me, followingId: target }).lean();
  if (existing) {return { created: false, followId: String(existing._id) };}

  const today = await Follow.countDocuments({
    followerId: me,
    createdAt: { $gt: new Date(Date.now() - DAY_MS) },
  });
  if (today >= DAILY_LIMIT) {
    throw new AppError('TOO_MANY_REQUESTS', 'Слишком много подписок за сутки. Попробуйте завтра', 429);
  }

  let created;
  try {
    created = await Follow.create({ followerId: me, followingId: target });
  } catch (err) {
    // Параллельный запрос уже подписал.
    if (err && err.code === 11000) {
      const row = await Follow.findOne({ followerId: me, followingId: target }).lean();
      return { created: false, followId: row ? String(row._id) : null };
    }
    throw err;
  }
  if (shouldNotify(me, target)) {notify(target, followerPush({ _id: me, name: meDoc.name }));}
  changed(io, me, target);
  return { created: true, followId: String(created._id) };
}

/** Отписаться. */
async function unfollow(meId, targetId, io = null) {
  if (!isId(targetId)) {throw new AppError('NOT_FOUND', 'Пользователь не найден', 404);}
  const r = await Follow.deleteOne({ followerId: meId, followingId: targetId });
  if (r && r.deletedCount) {changed(io, meId, targetId);}
  return Boolean(r && r.deletedCount);
}

/** Убрать подписчицу из своих подписчиц (как «Удалить» в Instagram). */
async function removeFollower(meId, followerId, io = null) {
  if (!isId(followerId)) {throw new AppError('NOT_FOUND', 'Пользователь не найден', 404);}
  const r = await Follow.deleteOne({ followerId, followingId: meId });
  if (r && r.deletedCount) {changed(io, meId, followerId);}
  return Boolean(r && r.deletedCount);
}

/** Блокировка: снять подписки в обе стороны. Возвращает, сколько снято. */
async function breakBetween(a, b, io = null) {
  const r = await Follow.deleteMany({
    $or: [
      { followerId: a, followingId: b },
      { followerId: b, followingId: a },
    ],
  });
  const n = (r && r.deletedCount) || 0;
  if (n) {changed(io, a, b);}
  return n;
}

/** Удаление аккаунта: все подписки человека и на него. */
function deleteAllFor(userId) {
  return Follow.deleteMany({ $or: [{ followerId: userId }, { followingId: userId }] });
}

/* --------------------------------- чтение --------------------------------- */

/** Мои отношения с другой: подписана ли я, подписана ли она, id записей. */
async function relation(meId, otherId) {
  const rows = await Follow.find({
    $or: [
      { followerId: meId, followingId: otherId },
      { followerId: otherId, followingId: meId },
    ],
  }).select('followerId followingId').lean();
  const mine = rows.find((r) => sameId(r.followerId, meId));
  const theirs = rows.find((r) => sameId(r.followerId, otherId));
  return {
    iFollow: Boolean(mine),
    followsMe: Boolean(theirs),
    myFollowId: mine ? String(mine._id) : null,
    theirFollowId: theirs ? String(theirs._id) : null,
  };
}

async function counts(userId) {
  const [followersCount, followingCount] = await Promise.all([
    Follow.countDocuments({ followingId: userId }),
    Follow.countDocuments({ followerId: userId }),
  ]);
  return { followersCount, followingCount };
}

/** id тех, на кого я подписана (истории в ленте — сначала они). */
async function followingIds(meId) {
  const rows = await Follow.find({ followerId: meId }).select('followingId').lean();
  return new Set(rows.map((r) => String(r.followingId)));
}

/** Люди по id: без скрытых и без заблокированных мной/меня, порядок как в ids. */
async function visiblePeople(meId, ids, meBlocked) {
  if (!ids.length) {return [];}
  const users = await User.find({ _id: { $in: ids } }).select(PERSON_FIELDS).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return ids
    .map((id) => byId.get(String(id)))
    .filter((u) => u && !hiddenPerson(u) && !meBlocked.has(String(u._id)) && !blocks(u, meId));
}

async function myBlocked(meId) {
  const me = await User.findById(meId).select('blockedUsers').lean();
  return new Set(((me && me.blockedUsers) || []).map(String));
}

/** Пометки «я подписана / подписана на меня» для списка людей. */
async function marks(meId, ids) {
  if (!ids.length) {return { iFollow: new Set(), followsMe: new Set() };}
  const [mine, theirs] = await Promise.all([
    Follow.find({ followerId: meId, followingId: { $in: ids } }).select('followingId').lean(),
    Follow.find({ followerId: { $in: ids }, followingId: meId }).select('followerId').lean(),
  ]);
  return {
    iFollow: new Set(mine.map((r) => String(r.followingId))),
    followsMe: new Set(theirs.map((r) => String(r.followerId))),
  };
}

/**
 * Подписчицы (kind='followers') или подписки (kind='following') участницы,
 * новые сверху, по 50, курсор — время подписки последней в странице.
 */
async function listPeople(meId, targetId, kind, cursor = null, limit = PAGE_LIMIT) {
  await visibleTarget(meId, targetId);
  const followers = kind === 'followers';
  const filter = followers ? { followingId: targetId } : { followerId: targetId };
  if (cursor) {
    const at = new Date(cursor);
    if (!Number.isNaN(at.getTime())) {filter.createdAt = { $lt: at };}
  }
  const rows = await Follow.find(filter).sort({ createdAt: -1 }).limit(limit + 1).lean();
  const page = rows.slice(0, limit);
  const ids = page.map((r) => String(followers ? r.followerId : r.followingId));
  const people = await visiblePeople(String(meId), ids, await myBlocked(meId));
  const m = await marks(meId, people.map((u) => String(u._id)));
  return {
    people: people.map((u) => ({
      ...person(u),
      isMe: sameId(u._id, meId),
      iFollow: m.iFollow.has(String(u._id)),
      followsMe: m.followsMe.has(String(u._id)),
    })),
    nextCursor: rows.length > limit ? new Date(page[page.length - 1].createdAt).toISOString() : null,
  };
}

/** До 3 подписчиц для строки под именем: сначала с фото, потом недавние. */
async function followersPreview(targetId, meBlocked, meId) {
  const rows = await Follow.find({ followingId: targetId })
    .select('followerId createdAt')
    .sort({ createdAt: -1 })
    .limit(PREVIEW_SCAN)
    .lean();
  const people = await visiblePeople(String(meId), rows.map((r) => String(r.followerId)), meBlocked);
  const withPhoto = people.filter((u) => u.avatarUrl);
  const noPhoto = people.filter((u) => !u.avatarUrl);
  return [...withPhoto, ...noPhoto].slice(0, PREVIEW_LIMIT).map(person);
}

/** Взаимные подписки (для старого раздела «Друзья» версии 1.0.7). */
async function mutualIds(meId) {
  const [mine, theirs] = await Promise.all([
    Follow.find({ followerId: meId }).select('followingId createdAt').sort({ createdAt: -1 }).lean(),
    Follow.find({ followingId: meId }).select('followerId').lean(),
  ]);
  const back = new Set(theirs.map((r) => String(r.followerId)));
  return mine.map((r) => String(r.followingId)).filter((id) => back.has(id));
}

module.exports = {
  DAILY_LIMIT,
  isId,
  follow,
  unfollow,
  removeFollower,
  breakBetween,
  deleteAllFor,
  relation,
  counts,
  followingIds,
  visiblePeople,
  myBlocked,
  listPeople,
  followersPreview,
  mutualIds,
  person,
  _shouldNotify: shouldNotify,
  _notifiedAt: notifiedAt,
};
