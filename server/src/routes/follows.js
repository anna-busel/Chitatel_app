const { Router } = require('express');
const { requireAuth } = require('../middleware/auth');
const { success } = require('../utils/response');
const follows = require('../services/follow.service');

/**
 * Подписки, как в Instagram (19.12.2026). Под /api/follows:
 *   POST   /                       {userId} — подписаться
 *   GET    /counts                          — мои подписчицы и подписки (числа)
 *   DELETE /:userId                         — отписаться
 *   DELETE /followers/:userId               — убрать её из моих подписчиц
 *   GET    /:userId/followers?cursor        — подписчицы участницы
 *   GET    /:userId/following?cursor        — её подписки
 *
 * Правила — в services/follow.service.js.
 */
const router = Router();
router.use(requireAuth);

const ioOf = (req) => (req.app && req.app.get && req.app.get('io')) || null;

async function state(meId, otherId) {
  const r = await follows.relation(meId, otherId);
  return { userId: String(otherId), iFollow: r.iFollow, followsMe: r.followsMe };
}

router.get('/counts', async (req, res, next) => {
  try {
    return success(res, await follows.counts(req.user.userId));
  } catch (err) {
    return next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const target = String((req.body && req.body.userId) || '');
    await follows.follow(req.user.userId, target, ioOf(req));
    return success(res, await state(req.user.userId, target));
  } catch (err) {
    return next(err);
  }
});

router.delete('/followers/:userId', async (req, res, next) => {
  try {
    await follows.removeFollower(req.user.userId, req.params.userId, ioOf(req));
    return success(res, await state(req.user.userId, req.params.userId));
  } catch (err) {
    return next(err);
  }
});

router.delete('/:userId', async (req, res, next) => {
  try {
    await follows.unfollow(req.user.userId, req.params.userId, ioOf(req));
    return success(res, await state(req.user.userId, req.params.userId));
  } catch (err) {
    return next(err);
  }
});

for (const kind of ['followers', 'following']) {
  router.get(`/:userId/${kind}`, async (req, res, next) => {
    try {
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : null;
      const page = await follows.listPeople(String(req.user.userId), req.params.userId, kind, cursor);
      return success(res, page);
    } catch (err) {
      return next(err);
    }
  });
}

module.exports = router;
