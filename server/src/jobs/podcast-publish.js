const cron = require('node-cron');
const logger = require('../config/logger');
const { sendDuePodcastPushes } = require('../services/club-podcast.service');

/**
 * Отложенная публикация подкастов (UPDATES-PLAN PS, 16.12.2026).
 *
 * Подкаст с будущим publishedAt участницам не виден, пока время не наступит
 * (фильтр в serializePodcasts и в ссылке на аудио) — для этого cron не нужен.
 * Раз в минуту рассылаем пуш по наступившим подкастам, у которых при загрузке
 * отмечен пуш (pushPending). ⚠️ PM2 — строго fork mode, 1 инстанс.
 */
function schedulePodcastPublish() {
  cron.schedule('* * * * *', () => {
    sendDuePodcastPushes().catch((err) => {
      logger.error('Podcast publish cron error', { message: err.message });
    });
  });
  logger.info('Podcast publish cron scheduled: every minute');
}

module.exports = { schedulePodcastPublish };
