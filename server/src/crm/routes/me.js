const express = require('express');
const { z } = require('zod');
const { success } = require('../../utils/response');
const { validate } = require('../../middleware/validate');
const { AppError } = require('../../middleware/error');
const svc = require('../services/me.service');

/**
 * Личный кабинет на сайте (CRM-PLAN E5a, 30.12.2026). Без входа в CRM.
 * Монтируется в app.js до /api/pay: app.use('/api/pay/me', meRouter);
 * на POST /link и /login — лимит запросов.
 *
 *   POST /api/pay/me/link { email }          → { sent }        ссылка для входа на почту
 *   POST /api/pay/me/login { t }             → { token }       токен сессии (24 ч)
 *   GET  /api/pay/me                         → кабинет         Authorization: Bearer <token>
 *   POST /api/pay/me/orders/:num/resend      → { sent, to }    письмо со ссылками ещё раз
 */
const router = express.Router();

const linkSchema = z.object({ email: z.string().trim().max(254) }).strict();
const loginSchema = z.object({ t: z.string().min(10).max(2000) }).strict();

function session(req, _res, next) {
  const h = String(req.headers.authorization || '');
  const email = svc.emailFromSession(h.startsWith('Bearer ') ? h.slice(7) : null);
  if (!email) {return next(new AppError('UNAUTHORIZED', 'Войдите по ссылке из письма', 401));}
  req.meEmail = email;
  return next();
}

router.post('/link', validate(linkSchema), async (req, res, next) => {
  try {
    return success(res, await svc.requestLink(req.body.email));
  } catch (err) {
    return next(err);
  }
});

router.post('/login', validate(loginSchema), (req, res, next) => {
  try {
    return success(res, svc.login(req.body.t));
  } catch (err) {
    return next(err);
  }
});

router.get('/', session, async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    return success(res, await svc.overview(req.meEmail));
  } catch (err) {
    return next(err);
  }
});

router.post('/orders/:num/resend', session, async (req, res, next) => {
  try {
    return success(res, await svc.resendLetter(req.meEmail, req.params.num));
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
