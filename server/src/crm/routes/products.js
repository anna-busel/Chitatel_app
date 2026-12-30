const express = require('express');
const mongoose = require('mongoose');
const { z } = require('zod');
const { success } = require('../../utils/response');
const { validate } = require('../../middleware/validate');
const { AppError } = require('../../middleware/error');
const { requireCrm } = require('../middleware/auth');
const { setAudit } = require('../middleware/audit');
const svc = require('../services/products.service');

/**
 * Продукты CRM (CRM-PLAN E1, 01.12.2026):
 *   GET   /api/crm/products?chip&q  → { chip, counts, items }   (все роли)
 *   GET   /api/crm/products/meta    → { books, packages, clubMonths, cats, currencies } (все роли)
 *   GET   /api/crm/products/:id     → карточка (все роли)
 *   POST  /api/crm/products         → карточка ('products')
 *   PATCH /api/crm/products/:id     → карточка ('products')
 *   POST  /api/crm/products/:id/archive | /restore → карточка ('products')
 *   POST  /api/crm/products/sell-month { clubMonthId, price? } → карточка ('products')
 *
 * Менеджер видит продукты только для просмотра (как в прототипе).
 */
const router = express.Router();

const isId = (v) => mongoose.Types.ObjectId.isValid(v) && /^[a-f0-9]{24}$/i.test(String(v));
const checkId = (req, _res, next) =>
  (isId(req.params.id) ? next() : next(new AppError('VALIDATION_ERROR', 'Продукт не найден', 404)));

const money = z.union([z.number().min(0).max(1000000), z.null()]);
const grantSchema = z.object({
  type: z.enum(['month', 'months', 'year', 'book', 'pack', 'tier2', 'deposit', 'none']),
  months: z.array(z.string().max(10)).max(24).optional(),
  bookSlugs: z.array(z.string().max(200)).max(100).optional(),
  packageSlug: z.string().max(200).nullable().optional(),
  deposit: z.union([z.number().min(0).max(1000000), z.null()]).optional(),
});
const termSchema = z.object({
  mode: z.enum(['forever', 'date', 'months']),
  date: z.string().max(40).nullable().optional(),
  n: z.union([z.number().int(), z.null()]).optional(),
});
const fields = {
  name: z.string().trim().min(1).max(200),
  slug: z.string().trim().min(1).max(80),
  cat: z.enum(['club', 'content', 'card', 'other']),
  price: money,
  cur: z.enum(['BYN', 'USD', 'RUB', 'GEL', 'EUR']),
  // E6: цены для lava.top в рублях и долларах (null — нет).
  altPrices: z.object({ RUB: money.optional(), USD: money.optional() }).strict(),
  active: z.boolean(),
  desc: z.string().max(4000),
  letter: z.string().max(10000),
  tgLink: z.string().max(300).nullable(),
  ask: z.string().max(300),
  grant: grantSchema,
  term: termSchema,
  accessOnFirstPayment: z.boolean(),
  materialsForever: z.boolean(),
  chatForever: z.boolean(),
  tier2: z.boolean(),
  sellSeparately: z.boolean(),
  appleProductId: z.string().max(200).nullable(),
  googleProductId: z.string().max(200).nullable(),
};
const createSchema = z.object({
  ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()])),
  name: fields.name,
  slug: fields.slug,
  cat: fields.cat,
}).strict();
const patchSchema = z
  .object(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()])))
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'Нечего сохранять' });
const sellSchema = z.object({
  clubMonthId: z.string().regex(/^[a-f0-9]{24}$/i),
  price: money.optional(),
}).strict();

const auditSnap = (p) => (p ? { name: p.name, slug: p.slug, price: p.price, cur: p.cur, active: p.active, grant: p.grant } : null);

router.get('/', requireCrm(), async (req, res, next) => {
  try {
    const chip = String(req.query.chip || 'all');
    const q = String(req.query.q || '').slice(0, 100);
    return success(res, await svc.listProducts({ chip, q }));
  } catch (err) {
    return next(err);
  }
});

router.get('/meta', requireCrm(), async (req, res, next) => {
  try {
    return success(res, await svc.productsMeta());
  } catch (err) {
    return next(err);
  }
});

router.post('/sell-month', requireCrm('products'), validate(sellSchema), async (req, res, next) => {
  try {
    const card = await svc.sellMonth(req.body);
    setAudit(res, { action: 'product.sell_month', entity: 'CrmProduct', entityId: card.id, before: null, after: auditSnap(card) });
    return success(res, card, 201);
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', requireCrm(), checkId, async (req, res, next) => {
  try {
    return success(res, await svc.getProduct(req.params.id));
  } catch (err) {
    return next(err);
  }
});

router.post('/', requireCrm('products'), validate(createSchema), async (req, res, next) => {
  try {
    const card = await svc.createProduct(req.body);
    setAudit(res, { action: 'product.create', entity: 'CrmProduct', entityId: card.id, before: null, after: auditSnap(card) });
    return success(res, card, 201);
  } catch (err) {
    return next(err);
  }
});

router.patch('/:id', requireCrm('products'), checkId, validate(patchSchema), async (req, res, next) => {
  try {
    const { before, card } = await svc.updateProduct(req.params.id, req.body);
    setAudit(res, { action: 'product.update', entity: 'CrmProduct', entityId: card.id, before: auditSnap(before), after: auditSnap(card) });
    return success(res, card);
  } catch (err) {
    return next(err);
  }
});

const archiveRoute = (archived) => async (req, res, next) => {
  try {
    const { before, card } = await svc.setArchived(req.params.id, archived);
    setAudit(res, {
      action: archived ? 'product.archive' : 'product.restore',
      entity: 'CrmProduct',
      entityId: card.id,
      before: auditSnap(before),
      after: auditSnap(card),
    });
    return success(res, card);
  } catch (err) {
    return next(err);
  }
};

router.post('/:id/archive', requireCrm('products'), checkId, archiveRoute(true));
router.post('/:id/restore', requireCrm('products'), checkId, archiveRoute(false));

module.exports = router;
