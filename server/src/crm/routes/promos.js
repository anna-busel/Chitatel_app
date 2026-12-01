const express = require('express');
const mongoose = require('mongoose');
const { z } = require('zod');
const { success } = require('../../utils/response');
const { validate } = require('../../middleware/validate');
const { AppError } = require('../../middleware/error');
const { requireCrm } = require('../middleware/auth');
const { setAudit } = require('../middleware/audit');
const svc = require('../services/promos.service');

/**
 * Промокоды и акции (CRM-PLAN E2, 01.12.2026):
 *   GET    /api/crm/promos            → { items }          (все роли)
 *   POST   /api/crm/promos            → строка ('promo')
 *   PATCH  /api/crm/promos/:id { active, limit, until } → строка ('promo')
 *   DELETE /api/crm/promos/:id        — только неиспользованный ('promo')
 */
const router = express.Router();

const checkId = (req, _res, next) =>
  (mongoose.Types.ObjectId.isValid(req.params.id) && /^[a-f0-9]{24}$/i.test(req.params.id)
    ? next()
    : next(new AppError('VALIDATION_ERROR', 'Промокод не найден', 404)));

const limit = z.union([z.number().int().min(1).max(1000000), z.null()]);
const until = z.union([z.string().max(40), z.null()]);
const createSchema = z.object({
  code: z.string().trim().min(1).max(30),
  type: z.enum(['%', 'fixed']),
  value: z.number().positive().max(1000000),
  scope: z.enum(['all', 'club', 'content']).optional(),
  limit: limit.optional(),
  until: until.optional(),
}).strict();
const patchSchema = z.object({
  active: z.boolean().optional(),
  limit: limit.optional(),
  until: until.optional(),
}).strict().refine((b) => Object.keys(b).length > 0, { message: 'Нечего сохранять' });

const snap = (p) => (p ? { code: p.code, active: p.active, limit: p.limit, until: p.until, used: p.used } : null);

router.get('/', requireCrm(), async (req, res, next) => {
  try {
    return success(res, await svc.listPromos());
  } catch (err) {
    return next(err);
  }
});

router.post('/', requireCrm('promo'), validate(createSchema), async (req, res, next) => {
  try {
    const row = await svc.createPromo(req.body);
    setAudit(res, { action: 'promo.create', entity: 'CrmPromo', entityId: row.id, before: null, after: { ...snap(row), type: row.type, value: row.value, scope: row.scope } });
    return success(res, row, 201);
  } catch (err) {
    return next(err);
  }
});

router.patch('/:id', requireCrm('promo'), checkId, validate(patchSchema), async (req, res, next) => {
  try {
    const { before, row } = await svc.updatePromo(req.params.id, req.body);
    setAudit(res, { action: 'promo.update', entity: 'CrmPromo', entityId: row.id, before: snap(before), after: snap(row) });
    return success(res, row);
  } catch (err) {
    return next(err);
  }
});

router.delete('/:id', requireCrm('promo'), checkId, async (req, res, next) => {
  try {
    const p = await svc.deletePromo(req.params.id);
    setAudit(res, { action: 'promo.delete', entity: 'CrmPromo', entityId: p._id, before: snap(p), after: null });
    return success(res, { id: String(p._id) });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
