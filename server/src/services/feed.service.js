const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const logger = require('../config/logger');
const { AppError } = require('../middleware/error');
const FeedPost = require('../models/FeedPost');
const FeedLike = require('../models/FeedLike');
const { ALLOWED_REACTIONS } = require('../models/ChatMessage');
const User = require('../models/User');
const Book = require('../models/Book');
const ShelfItem = require('../models/ShelfItem');
const { followingIds } = require('./follow.service');
const imageService = require('./image.service');
const streakService = require('./streak.service');

/**
 * Лента фото на Главной (UPDATES-PLAN H, 18.12.2026; в выпуске 1.0.8 вместе с
 * полкой, серией и доработками чата — решение Гиорги 17.12).
 *
 * Что есть: фото книги с подписью и книгой (H2), лента по курсору (H3),
 * истории за 24 часа (H3), лайки (H8), жалоба (A1, POST /api/reports
 * targetType feed_post), скрытие Анной, удаление своего поста, удаление всего
 * вместе с аккаунтом (A4), фото в ленте засчитывает день серии (H7). Событий
 * (H4) нет — ждём решения Анны.
 *
 * Видят ленту только зарегистрированные (H6, решение Анны 26.10), в том числе
 * без подписки (Гиорги 13.12). Не видно: скрытые посты, посты тех, кого я
 * заблокировала, и тех, кто заблокировал меня, посты забаненных.
 *
 * Публиковать может зарегистрированная, не забаненная, без мьюта, принявшая
 * правила сообщества (A3, Apple 1.2), не больше DAILY_LIMIT фото за сутки.
 */

const PAGE_SIZE = 20;
const DAILY_LIMIT = 10;
const STORY_HOURS = 24;
const STORY_GROUPS_MAX = 60;
const CAPTION_MAX = 500;

/* ---------------------------- кто кого не видит ---------------------------- */

/**
 * Авторы, чьи посты мне не показываем: заблокированные мной, заблокировавшие
 * меня, забаненные. Удалённые аккаунты постов не имеют (A4).
 */
async function hiddenAuthorIds(meId) {
  const [me, blockers, banned] = await Promise.all([
    User.findById(meId).select('blockedUsers').lean(),
    User.find({ blockedUsers: meId }).select('_id').lean(),
    User.find({ isBanned: true }).select('_id').lean(),
  ]);
  const ids = new Set();
  for (const id of (me && me.blockedUsers) || []) {ids.add(String(id));}
  for (const u of blockers) {ids.add(String(u._id));}
  for (const u of banned) {ids.add(String(u._id));}
  return ids;
}

function toObjectIds(set) {
  return [...set].filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id));
}

/* -------------------------------- выдача -------------------------------- */

function urlOf(relPath) {
  return relPath ? imageService.generateImageSignedUrl(relPath) : null;
}

/** Книги к постам: разборы из каталога и книги с полки. */
async function booksFor(posts) {
  const bookIds = new Set();
  const shelfIds = new Set();
  for (const p of posts) {
    if (p.bookId) {bookIds.add(String(p.bookId));}
    if (p.shelfItemId) {shelfIds.add(String(p.shelfItemId));}
  }
  const [books, shelf] = await Promise.all([
    bookIds.size
      ? Book.find({ _id: { $in: [...bookIds] } }).select('title author coverImageUrl').lean()
      : [],
    shelfIds.size
      ? ShelfItem.find({ _id: { $in: [...shelfIds] } })
        .select('bookId customTitle customAuthor photoStoragePath')
        .lean()
      : [],
  ]);
  // Книга с полки может быть разбором из каталога — догружаем его.
  const extra = shelf.filter((s) => s.bookId && !bookIds.has(String(s.bookId)))
    .map((s) => String(s.bookId));
  const extraBooks = extra.length
    ? await Book.find({ _id: { $in: extra } }).select('title author coverImageUrl').lean()
    : [];
  const bookMap = new Map([...books, ...extraBooks].map((b) => [String(b._id), b]));
  const shelfMap = new Map(shelf.map((s) => [String(s._id), s]));
  return { bookMap, shelfMap };
}

function bookOf(post, { bookMap, shelfMap }) {
  const fromCatalog = (b) => (b ? {
    bookId: String(b._id),
    title: b.title || '',
    author: b.author || '',
    coverUrl: b.coverImageUrl || null,
  } : null);
  if (post.bookId) {return fromCatalog(bookMap.get(String(post.bookId)));}
  if (post.shelfItemId) {
    const s = shelfMap.get(String(post.shelfItemId));
    if (!s) {return null;}
    if (s.bookId) {return fromCatalog(bookMap.get(String(s.bookId)));}
    return {
      bookId: null,
      title: s.customTitle || '',
      author: s.customAuthor || '',
      coverUrl: urlOf(s.photoStoragePath),
    };
  }
  return null;
}

const emojiOf = (like) => (like && ALLOWED_REACTIONS.includes(like.emoji) ? like.emoji : '❤️');

/**
 * Реакции постов (23.12.2026): postId → {list: [{emoji, count}] в порядке
 * набора чата, mine: моя реакция или null}. Одна выборка на страницу.
 */
async function reactionsFor(postIds, meId) {
  const map = new Map();
  if (postIds.length === 0) {return map;}
  const likes = await FeedLike.find({ postId: { $in: postIds } }).select('postId userId emoji').lean();
  for (const l of likes) {
    const key = String(l.postId);
    if (!map.has(key)) {map.set(key, { counts: new Map(), mine: null });}
    const e = map.get(key);
    const emoji = emojiOf(l);
    e.counts.set(emoji, (e.counts.get(emoji) || 0) + 1);
    if (String(l.userId) === String(meId)) {e.mine = emoji;}
  }
  for (const e of map.values()) {
    e.list = ALLOWED_REACTIONS
      .filter((emoji) => e.counts.has(emoji))
      .map((emoji) => ({ emoji, count: e.counts.get(emoji) }));
  }
  return map;
}

/**
 * Посты → ответ API. Авторы, лайки и книги догружаются одним запросом на
 * страницу.
 */
async function serializePosts(posts, meId) {
  if (posts.length === 0) {return [];}
  const authorIds = [...new Set(posts.map((p) => String(p.userId)))];
  const postIds = posts.map((p) => p._id);
  const [authors, reactionMap, books] = await Promise.all([
    User.find({ _id: { $in: authorIds } }).select('name avatarUrl role').lean(),
    reactionsFor(postIds, meId),
    booksFor(posts),
  ]);
  const authorMap = new Map(authors.map((u) => [String(u._id), u]));
  return posts.map((p) => {
    const a = authorMap.get(String(p.userId)) || {};
    const photoUrl = urlOf(p.photoStoragePath);
    return {
      id: String(p._id),
      type: p.type,
      author: {
        id: String(p.userId),
        name: a.name || '',
        avatarUrl: a.avatarUrl || null,
        isAdmin: a.role === 'admin',
      },
      photoUrl,
      previewUrl: urlOf(p.previewStoragePath) || photoUrl,
      width: p.width || null,
      height: p.height || null,
      caption: p.caption || '',
      book: bookOf(p, books),
      likeCount: Math.max(0, p.likeCount || 0),
      likedByMe: !!(reactionMap.get(String(p._id)) || {}).mine,
      myReaction: (reactionMap.get(String(p._id)) || {}).mine || null,
      reactions: (reactionMap.get(String(p._id)) || {}).list || [],
      isMine: String(p.userId) === String(meId),
      createdAt: p.createdAt,
    };
  });
}

/** Курсор страницы: '<createdAt ms>_<id>' последнего поста. */
function encodeCursor(post) {
  return `${new Date(post.createdAt).getTime()}_${post._id}`;
}

function decodeCursor(cursor) {
  if (!cursor) {return null;}
  const m = /^(\d{1,15})_([0-9a-f]{24})$/i.exec(String(cursor));
  if (!m) {
    throw new AppError('VALIDATION_ERROR', 'Неверный курсор ленты', 400);
  }
  return { at: new Date(Number(m[1])), id: new mongoose.Types.ObjectId(m[2]) };
}

/**
 * H3: GET /api/feed?cursor&userId — лента от новых к старым, по PAGE_SIZE.
 * userId — только посты одной участницы (её профиль).
 */
async function listFeed(meId, { cursor = null, userId = null, limit = PAGE_SIZE } = {}) {
  const hidden = await hiddenAuthorIds(meId);
  const filter = { isHidden: false, type: 'photo' };
  if (userId) {
    if (!mongoose.Types.ObjectId.isValid(userId) || hidden.has(String(userId))) {
      return { posts: [], nextCursor: null };
    }
    filter.userId = new mongoose.Types.ObjectId(userId);
  } else if (hidden.size) {
    filter.userId = { $nin: toObjectIds(hidden) };
  }
  const c = decodeCursor(cursor);
  if (c) {
    filter.$or = [
      { createdAt: { $lt: c.at } },
      { createdAt: c.at, _id: { $lt: c.id } },
    ];
  }
  const size = Math.min(Math.max(Number(limit) || PAGE_SIZE, 1), 50);
  const rows = await FeedPost.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(size + 1)
    .lean();
  const page = rows.slice(0, size);
  return {
    posts: await serializePosts(page, meId),
    nextCursor: rows.length > size ? encodeCursor(page[page.length - 1]) : null,
  };
}

/**
 * H3: GET /api/feed/stories — фото за последние 24 часа, по людям. Сначала
 * мои, потом тех, на кого я подписана (19.12.2026, было: друзья), потом остальные; внутри групп — у кого новее. Фото в
 * группе — от старых к новым (как листают истории). Какие истории уже
 * просмотрены, помнит приложение.
 */
async function listStories(meId, now = new Date()) {
  const hidden = await hiddenAuthorIds(meId);
  const since = new Date(now.getTime() - STORY_HOURS * 3600 * 1000);
  const filter = { isHidden: false, type: 'photo', createdAt: { $gte: since } };
  if (hidden.size) {filter.userId = { $nin: toObjectIds(hidden) };}
  const rows = await FeedPost.find(filter).sort({ createdAt: -1 }).limit(500).lean();
  if (rows.length === 0) {return [];}

  const followIds = await followingIds(meId);

  const groups = new Map();
  for (const p of rows) {
    const key = String(p.userId);
    if (!groups.has(key)) {groups.set(key, []);}
    groups.get(key).push(p);
  }
  const rank = (uid) => {
    if (uid === String(meId)) {return 0;}
    return followIds.has(uid) ? 1 : 2;
  };
  const ordered = [...groups.entries()]
    .sort((a, b) => (rank(a[0]) - rank(b[0]))
      || (new Date(b[1][0].createdAt) - new Date(a[1][0].createdAt)))
    .slice(0, STORY_GROUPS_MAX);

  const allPosts = ordered.flatMap(([, posts]) => posts);
  const serialized = await serializePosts(allPosts, meId);
  const byId = new Map(serialized.map((s) => [s.id, s]));
  return ordered.map(([uid, posts]) => {
    const items = posts.slice().reverse().map((p) => byId.get(String(p._id)));
    return {
      author: items[0].author,
      isMe: uid === String(meId),
      isFollowing: followIds.has(uid),
      latestAt: posts[0].createdAt,
      posts: items,
    };
  });
}

/* ------------------------------- публикация ------------------------------- */

/** Проверки «можно ли публиковать» — общие для ленты и фото дня серии. */
async function assertCanPublish(userId, now = new Date()) {
  const user = await User.findById(userId)
    .select('isDeleted isBanned mutedUntil ugcRulesAcceptedAt')
    .lean();
  if (!user || user.isDeleted) {
    throw new AppError('UNAUTHORIZED', 'Пользователь не найден', 401);
  }
  if (user.isBanned) {
    throw new AppError('FORBIDDEN', 'Ваш аккаунт заблокирован за нарушение правил', 403);
  }
  if (user.mutedUntil && new Date(user.mutedUntil) > now) {
    throw new AppError('FORBIDDEN', 'Публикации для вас временно ограничены', 403);
  }
  if (!user.ugcRulesAcceptedAt) {
    throw new AppError('UGC_RULES_REQUIRED', 'Перед публикацией примите правила сообщества', 403);
  }
  const dayAgo = new Date(now.getTime() - 24 * 3600 * 1000);
  const recent = await FeedPost.countDocuments({ userId, createdAt: { $gte: dayAgo } });
  if (recent >= DAILY_LIMIT) {
    throw new AppError(
      'FEED_DAILY_LIMIT',
      `За сутки можно опубликовать до ${DAILY_LIMIT} фото. Новое можно будет добавить завтра`,
      429
    );
  }
}

async function removeFile(relPath) {
  if (!relPath) {return;}
  try {
    await fs.promises.unlink(imageService.absoluteImagePath(relPath));
  } catch (_e) {
    // файла уже нет
  }
}

async function saveImage(userId, file) {
  if (!file) {return null;}
  const normalized = await imageService.normalizeUpload(file);
  if (!normalized) {
    throw new AppError('VALIDATION_ERROR', 'Недопустимый тип файла. Разрешены JPEG, PNG, WEBP, HEIC', 400);
  }
  const dir = imageService.feedDir(userId);
  await fs.promises.mkdir(dir, { recursive: true });
  const fileName = imageService.generateImageFileName(normalized.ext);
  await fs.promises.writeFile(path.join(dir, fileName), normalized.buffer);
  return imageService.relativeFeedPath(userId, fileName);
}

/** Книга к посту: разбор из каталога или своя запись на полке. */
async function resolveBook(userId, { bookId, shelfItemId }) {
  if (shelfItemId) {
    if (!mongoose.Types.ObjectId.isValid(shelfItemId)) {
      throw new AppError('NOT_FOUND', 'Книга на полке не найдена', 404);
    }
    const item = await ShelfItem.findOne({ _id: shelfItemId, userId, removedAt: null })
      .select('_id bookId')
      .lean();
    if (!item) {
      throw new AppError('NOT_FOUND', 'Книга на полке не найдена', 404);
    }
    return item.bookId
      ? { bookId: item.bookId, shelfItemId: null }
      : { bookId: null, shelfItemId: item._id };
  }
  if (bookId) {
    if (!mongoose.Types.ObjectId.isValid(bookId)) {
      throw new AppError('NOT_FOUND', 'Разбор не найден', 404);
    }
    const book = await Book.findOne({ _id: bookId, isPublished: true }).select('_id').lean();
    if (!book) {
      throw new AppError('NOT_FOUND', 'Разбор не найден', 404);
    }
    return { bookId: book._id, shelfItemId: null };
  }
  return { bookId: null, shelfItemId: null };
}

function cleanSize(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 && n <= 20000 ? n : null;
}

/**
 * H2 + H7: опубликовать фото. files.photo — обязательно, files.preview — по
 * желанию. Возвращает { post, mark } — mark как у серии (newlyCounted,
 * freezeEarned) или null, если серия не отметилась.
 */
async function publishPhoto(userId, {
  photo,
  preview = null,
  caption = '',
  bookId = null,
  shelfItemId = null,
  width = null,
  height = null,
  source = 'feed',
}, now = new Date()) {
  if (!photo) {
    throw new AppError('VALIDATION_ERROR', 'Выберите фото', 400);
  }
  const text = String(caption || '').trim();
  if (text.length > CAPTION_MAX) {
    throw new AppError('VALIDATION_ERROR', `Подпись — до ${CAPTION_MAX} символов`, 400);
  }
  await assertCanPublish(userId, now);
  const book = await resolveBook(userId, { bookId, shelfItemId });

  const photoPath = await saveImage(userId, photo);
  let previewPath = null;
  let post;
  try {
    previewPath = await saveImage(userId, preview);
    post = await FeedPost.create({
      userId,
      type: 'photo',
      source,
      photoStoragePath: photoPath,
      previewStoragePath: previewPath,
      width: cleanSize(width),
      height: cleanSize(height),
      caption: text,
      bookId: book.bookId,
      shelfItemId: book.shelfItemId,
    });
  } catch (err) {
    await removeFile(photoPath);
    await removeFile(previewPath);
    throw err;
  }

  let mark = null;
  try {
    mark = await streakService.recordPhoto(userId, photoPath, now);
  } catch (err) {
    // Пост уже опубликован — серия не должна его отменять.
    logger.warn('feed: серия не отметилась', { userId: String(userId), message: err.message });
  }

  const [serialized] = await serializePosts([post.toObject()], userId);
  return { post: serialized, mark };
}

/* ------------------------------ лайки, удаление ------------------------------ */

/** Пост, который я вижу (не скрыт, автор не скрыт от меня). */
async function findVisiblePost(meId, postId) {
  if (!mongoose.Types.ObjectId.isValid(postId)) {
    throw new AppError('NOT_FOUND', 'Пост не найден', 404);
  }
  const post = await FeedPost.findOne({ _id: postId, isHidden: false }).lean();
  if (!post) {
    throw new AppError('NOT_FOUND', 'Пост не найден', 404);
  }
  const hidden = await hiddenAuthorIds(meId);
  if (hidden.has(String(post.userId))) {
    throw new AppError('NOT_FOUND', 'Пост не найден', 404);
  }
  return post;
}

/**
 * H8 (23.12.2026 — смайлы, как в чате): поставить, сменить или снять реакцию.
 * Тот же смайл ещё раз — снять; другой — заменить (одна реакция на пост).
 * Без emoji — ❤️ (двойное нажатие). Возвращает {liked, likeCount, myReaction,
 * reactions}.
 */
async function toggleLike(meId, postId, emoji = '❤️') {
  if (!ALLOWED_REACTIONS.includes(emoji)) {
    throw new AppError('VALIDATION_ERROR', 'Такой реакции нет', 400);
  }
  const post = await findVisiblePost(meId, postId);
  const existing = await FeedLike.findOne({ postId: post._id, userId: meId }).select('emoji').lean();
  if (existing && emojiOf(existing) === emoji) {
    const removed = await FeedLike.deleteOne({ postId: post._id, userId: meId });
    if (removed.deletedCount > 0) {
      await FeedPost.updateOne({ _id: post._id, likeCount: { $gt: 0 } }, { $inc: { likeCount: -1 } });
    }
  } else if (existing) {
    await FeedLike.updateOne({ postId: post._id, userId: meId }, { $set: { emoji } });
  } else {
    try {
      await FeedLike.create({ postId: post._id, userId: meId, emoji });
      await FeedPost.updateOne({ _id: post._id }, { $inc: { likeCount: 1 } });
    } catch (err) {
      // Двойное нажатие: реакция уже стоит — ставим этот смайл.
      if (!(err && err.code === 11000)) {throw err;}
      await FeedLike.updateOne({ postId: post._id, userId: meId }, { $set: { emoji } });
    }
  }
  const [fresh, reactionMap] = await Promise.all([
    FeedPost.findById(post._id).select('likeCount').lean(),
    reactionsFor([post._id], meId),
  ]);
  const r = reactionMap.get(String(post._id)) || { list: [], mine: null };
  return {
    liked: !!r.mine,
    likeCount: Math.max(0, (fresh && fresh.likeCount) || 0),
    myReaction: r.mine || null,
    reactions: r.list || [],
  };
}

async function destroyPost(post) {
  await FeedLike.deleteMany({ postId: post._id });
  await FeedPost.deleteOne({ _id: post._id });
  await streakService.forgetDayPhoto(post.userId, [post.previewStoragePath, post.photoStoragePath]);
  await removeFile(post.photoStoragePath);
  await removeFile(post.previewStoragePath);
}

/** Удалить свой пост. */
async function deleteOwnPost(meId, postId) {
  if (!mongoose.Types.ObjectId.isValid(postId)) {
    throw new AppError('NOT_FOUND', 'Пост не найден', 404);
  }
  const post = await FeedPost.findOne({ _id: postId, userId: meId }).lean();
  if (!post) {
    throw new AppError('NOT_FOUND', 'Пост не найден', 404);
  }
  await destroyPost(post);
  return { deleted: true, id: String(post._id) };
}

/** Анна: скрыть пост (по жалобе или кнопкой в приложении). */
async function hidePost(postId) {
  if (!mongoose.Types.ObjectId.isValid(postId)) {return null;}
  return FeedPost.findOneAndUpdate(
    { _id: postId },
    { $set: { isHidden: true, hiddenAt: new Date() } },
    { new: true }
  ).lean();
}

/**
 * A4: удаление аккаунта — все посты с файлами, лайки на них и лайки самой
 * участницы (счётчики чужих постов уменьшаются).
 */
async function deleteUserFeed(userId) {
  const myLikes = await FeedLike.find({ userId }).select('postId').lean();
  if (myLikes.length) {
    await FeedPost.updateMany(
      { _id: { $in: myLikes.map((l) => l.postId) }, likeCount: { $gt: 0 } },
      { $inc: { likeCount: -1 } }
    );
    await FeedLike.deleteMany({ userId });
  }
  const posts = await FeedPost.find({ userId }).select('_id').lean();
  if (posts.length) {
    await FeedLike.deleteMany({ postId: { $in: posts.map((p) => p._id) } });
    await FeedPost.deleteMany({ userId });
  }
  try {
    await fs.promises.rm(imageService.feedDir(userId), { recursive: true, force: true });
  } catch (_e) {
    // не критично
  }
}

module.exports = {
  PAGE_SIZE,
  DAILY_LIMIT,
  STORY_HOURS,
  CAPTION_MAX,
  hiddenAuthorIds,
  serializePosts,
  listFeed,
  listStories,
  assertCanPublish,
  publishPhoto,
  toggleLike,
  ALLOWED_REACTIONS,
  deleteOwnPost,
  hidePost,
  deleteUserFeed,
};
