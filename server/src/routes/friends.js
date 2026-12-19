const { Router } = require('express');
const { requireAuth } = require('../middleware/auth');
const { success } = require('../utils/response');
const { AppError } = require('../middleware/error');
const Follow = require('../models/Follow');
const follows = require('../services/follow.service');

/**
 * Старый раздел «Друзья» для приложения 1.0.7 и раньше (19.12.2026).
 *
 * С 19.12.2026 вместо взаимных друзей — подписки, как в Instagram
 * (routes/follows.js). Пока у части участниц стоит старое приложение, его
 * экраны работают поверх подписок:
 *   GET    /                    — «друзья» = взаимные подписки
 *   GET    /requests            — «заявки» = подписчицы, на которых я не подписана;
 *                                 id заявки = id записи её подписки
 *   POST   /requests {userId}   — «отправить заявку» = подписаться
 *                                 (взаимно — сразу accepted, иначе pending)
 *   POST   /requests/:id/accept — «принять» = подписаться в ответ
 *   POST   /requests/:id/decline— «отклонить» = убрать её из подписчиц
 *   DELETE /:userId             — «удалить из друзей / отозвать» = снять подписки
 *                                 в обе стороны
 * Когда старых версий не останется, раздел можно убрать.
 */
const router = Router();
router.use(requireAuth);

const ioOf = (req) => (req.app && req.app.get && req.app.get('io')) || null;

router.get('/', async (req, res, next) => {
  try {
    const me = String(req.user.userId);
    const ids = await follows.mutualIds(me);
    const people = await follows.visiblePeople(me, ids, await follows.myBlocked(me));
    const friends = people.map(follows.person);
    return success(res, { friends, count: friends.length });
  } catch (err) {
    return next(err);
  }
});

router.get('/requests', async (req, res, next) => {
  try {
    const me = String(req.user.userId);
    const [theirs, mine] = await Promise.all([
      Follow.find({ followingId: me }).sort({ createdAt: -1 }).limit(200).lean(),
      Follow.find({ followerId: me }).select('followingId').lean(),
    ]);
    const iFollow = new Set(mine.map((r) => String(r.followingId)));
    const rows = theirs.filter((r) => !iFollow.has(String(r.followerId)));
    const people = await follows.visiblePeople(me, rows.map((r) => String(r.followerId)), await follows.myBlocked(me));
    const byId = new Map(people.map((u) => [String(u._id), u]));
    const requests = rows
      .filter((r) => byId.has(String(r.followerId)))
      .map((r) => ({ id: String(r._id), from: follows.person(byId.get(String(r.followerId))), createdAt: r.createdAt }));
    return success(res, { requests });
  } catch (err) {
    return next(err);
  }
});

router.post('/requests', async (req, res, next) => {
  try {
    const me = String(req.user.userId);
    const target = String((req.body && req.body.userId) || '');
    const { followId } = await follows.follow(me, target, ioOf(req));
    const r = await follows.relation(me, target);
    return success(res, r.followsMe
      ? { status: 'accepted' }
      : { status: 'pending', requestId: followId });
  } catch (err) {
    return next(err);
  }
});

/** «Заявка» — подписка на меня с этим id. */
async function followOfMe(req) {
  const id = req.params.id;
  const row = follows.isId(id) ? await Follow.findOne({ _id: id, followingId: req.user.userId }).lean() : null;
  if (!row) {throw new AppError('NOT_FOUND', 'Заявка не найдена', 404);}
  return row;
}

router.post('/requests/:id/accept', async (req, res, next) => {
  try {
    const row = await followOfMe(req);
    await follows.follow(req.user.userId, String(row.followerId), ioOf(req));
    return success(res, { status: 'accepted', userId: String(row.followerId) });
  } catch (err) {
    return next(err);
  }
});

router.post('/requests/:id/decline', async (req, res, next) => {
  try {
    const row = await followOfMe(req);
    await follows.removeFollower(req.user.userId, String(row.followerId), ioOf(req));
    return success(res, { status: 'none', userId: String(row.followerId) });
  } catch (err) {
    return next(err);
  }
});

router.delete('/:userId', async (req, res, next) => {
  try {
    const other = req.params.userId;
    if (!follows.isId(other)) {throw new AppError('NOT_FOUND', 'Пользователь не найден', 404);}
    await follows.breakBetween(req.user.userId, other, ioOf(req));
    return success(res, { status: 'none', userId: other });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
