const express = require('express');
const { z } = require('zod');
const { success } = require('../../utils/response');
const { validate } = require('../../middleware/validate');
const { requireCrm } = require('../middleware/auth');
const { setAudit } = require('../middleware/audit');
const svc = require('../services/settings.service');

/**
 * Настройки CRM — переводы на карту (E7) и курсы валют (E8), 10.12.2026.
 * Остальные вкладки экрана настроек (команда, интеграции, журнал) — блок M.
 *
 *   GET   /api/crm/settings → { requireTransferConfirm, transferCards, rates, ratesUpdatedAt } ('settings')
 *   PATCH /api/crm/settings { requireTransferConfirm?, transferCards?, rates? } → то же ('settings')
 */
const router = express.Router();

const CUR = z.enum(['BYN', 'USD', 'RUB', 'GEL', 'EUR']);
const rate = z.union([z.number(), z.string().trim().max(20), z.null()]);
const patchSchema = z.object({
  requireTransferConfirm: z.boolean().optional(),
  transferCards: z.array(z.object({
    name: z.string().trim().max(120),
    cur: CUR,
    details: z.string().max(2000).optional().default(''),
    active: z.boolean().optional().default(false),
  })).max(20).optional(),
  rates: z.object({ USD: rate.optional(), RUB: rate.optional(), EUR: rate.optional(), GEL: rate.optional() }).strict().optional(),
}).strict().refine((b) => Object.keys(b).length > 0, { message: 'Нечего сохранять' });

router.get('/', requireCrm('settings'), async (req, res, next) => {
  try {
    return success(res, svc.settingsView(await svc.getCrmSettings()));
  } catch (err) {
    return next(err);
  }
});

router.patch('/', requireCrm('settings'), validate(patchSchema), async (req, res, next) => {
  try {
    const { before, after } = await svc.updateCrmSettings(req.body);
    setAudit(res, { action: 'settings.update', entity: 'CrmSettings', entityId: null, before, after });
    return success(res, after);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
