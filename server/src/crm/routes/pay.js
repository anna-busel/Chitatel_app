const express = require('express');
const { z } = require('zod');
const { success } = require('../../utils/response');
const { validate } = require('../../middleware/validate');
const svc = require('../services/pay.service');

/**
 * Публичные API страниц оплаты (CRM-PLAN E3, 01.12.2026). Без входа.
 * Монтируется в app.js: app.use('/api/pay', payRouter); на POST — лимит.
 *
 *   GET  /api/pay/:slug                 → данные страницы продукта
 *   POST /api/pay/quote                 → { price, discount, total, cur, code }
 *   POST /api/pay/checkout              → { orderNum, next }
 *   GET  /api/pay/o/:num?k=             → счёт менеджера
 *   POST /api/pay/o/:num { k, method }  → { orderNum, next }
 *
 * E5 (10.12.2026), оплата с баланса — только после кода из письма (L7):
 *   POST /api/pay/balance/code   { email } | { num, k }        → { sent, to, ttlMin }
 *   POST /api/pay/balance/verify { email | num,k, code }      → { balanceToken, balance }
 *   checkout и /o/:num принимают { useBalance: true, balanceToken }.
 */
const router = express.Router();

const email = z.string().trim().max(254);
const amount = z.union([z.number(), z.string().max(20)]).optional().nullable();
const cur = z.enum(['BYN', 'USD', 'RUB', 'EUR', 'GEL']).optional().nullable();
const quoteSchema = z.object({
  slug: z.string().max(80),
  code: z.string().trim().max(30).optional().nullable(),
  amount,
  cur,
}).strict();
const checkoutSchema = z.object({
  slug: z.string().max(80),
  email,
  name: z.string().max(120).optional(),
  amount,
  promoCode: z.string().trim().max(30).optional().nullable(),
  gift: z.object({
    email: email.optional().nullable(),
    name: z.string().max(120).optional().nullable(),
    // E10: сертификат и дата доставки.
    from: z.enum(['friend', 'sister', 'mom']).optional().nullable(),
    fromName: z.string().max(120).optional().nullable(),
    wish: z.string().max(400).optional().nullable(),
    design: z.number().int().min(1).max(8).optional().nullable(),
    deliverAt: z.string().max(40).optional().nullable(),
  }).optional().nullable(),
  method: z.string().max(20).optional().nullable(),
  cur,
  consent: z.boolean().optional(),
  useBalance: z.boolean().optional(),
  balanceToken: z.string().max(2000).optional().nullable(),
}).strict();
const invoiceSchema = z.object({
  k: z.string().max(64),
  method: z.string().max(20).optional().nullable(),
  useBalance: z.boolean().optional(),
  balanceToken: z.string().max(2000).optional().nullable(),
}).strict();
const codeTarget = {
  email: email.optional(),
  num: z.union([z.number().int().positive(), z.string().regex(/^\d{1,10}$/)]).optional(),
  k: z.string().max(64).optional(),
};
const codeSchema = z.object(codeTarget).strict()
  .refine((b) => Boolean(b.email) !== Boolean(b.num), { message: 'Укажите почту' });
const verifySchema = z.object({ ...codeTarget, code: z.string().trim().min(1, 'Введите код').max(10) }).strict()
  .refine((b) => Boolean(b.email) !== Boolean(b.num), { message: 'Укажите почту' });

const toNum = (v) => (v === undefined || v === null || v === '' ? null : Number(String(v).replace(',', '.')));

router.get('/o/:num', async (req, res, next) => {
  try {
    return success(res, await svc.invoiceData(req.params.num, req.query.k));
  } catch (err) {
    return next(err);
  }
});

router.post('/o/:num', validate(invoiceSchema), async (req, res, next) => {
  try {
    return success(res, await svc.payInvoice(req.params.num, req.body));
  } catch (err) {
    return next(err);
  }
});

router.post('/balance/code', validate(codeSchema), async (req, res, next) => {
  try {
    return success(res, await svc.requestBalanceCode(req.body));
  } catch (err) {
    return next(err);
  }
});

router.post('/balance/verify', validate(verifySchema), async (req, res, next) => {
  try {
    return success(res, await svc.verifyBalanceCode(req.body));
  } catch (err) {
    return next(err);
  }
});

router.post('/quote', validate(quoteSchema), async (req, res, next) => {
  try {
    return success(res, await svc.quote({ ...req.body, amount: toNum(req.body.amount) }));
  } catch (err) {
    return next(err);
  }
});

router.post('/checkout', validate(checkoutSchema), async (req, res, next) => {
  try {
    return success(res, await svc.checkout({ ...req.body, amount: toNum(req.body.amount) }), 201);
  } catch (err) {
    return next(err);
  }
});

router.get('/:slug', async (req, res, next) => {
  try {
    return success(res, await svc.pageData(req.params.slug));
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
