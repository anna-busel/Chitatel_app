const cron = require('node-cron');
const logger = require('../../config/logger');
const { deliverDueGifts } = require('../services/access.service');

/**
 * Подарки с датой доставки (CRM-PLAN E10, 30.12.2026): раз в 5 минут
 * открываем доступ получательницам, у которых наступила выбранная дата, и
 * отправляем им письмо с сертификатом. Повтор безопасен (gift.deliveredAt).
 * ⚠️ PM2 — 1 инстанс, иначе cron задвоится (как остальные jobs).
 */
function scheduleCrmGiftDelivery() {
  cron.schedule('*/5 * * * *', () => {
    deliverDueGifts(new Date())
      .then((n) => {
        if (n) {logger.info('CRM gifts: доставлено', { orders: n });}
      })
      .catch((err) => logger.error('CRM gift delivery cron error', { message: err.message }));
  });
  logger.info('CRM gift delivery cron scheduled: every 5 minutes');
}

module.exports = { scheduleCrmGiftDelivery };
