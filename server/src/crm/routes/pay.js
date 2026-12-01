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
 */
const router = express.Router();

const email = z.string().trim().max(254);
const amount = z.union([z.number(), z.string().max(20)]).optional().nullable();
const quoteSchema = z.object({
  slug: z.string().max(80),
  code: z.string().trim().max(30).optional().nullable(),
  amount,
}).strict();
const checkoutSchema = z.object({
  slug: z.string().max(80),
  email,
  name: z.string().max(120).optional(),
  amount,
  promoCode: z.string().trim().max(30).optional().nullable(),
  gift: z.object({ email: email.optional().nullable(), name: z.string().max(120).optional().nullable() }).optional().nullable(),
  method: z.string().max(20),
  consent: z.boolean().optional(),
}).strict();
const invoiceSchema = z.object({ k: z.string().max(64), method: z.string().max(20) }).strict();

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
