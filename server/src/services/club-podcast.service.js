const logger = require('../config/logger');
const ClubMonth = require('../models/ClubMonth');
const pushService = require('./push.service');
const { findClubReaders } = require('./club-chat-push.service');

/**
 * Подкасты Анны в клубе (UPDATES-PLAN PD, 30.11.2026) и отложенная
 * публикация (PS, 16.12.2026).
 *
 * publishedAt — момент, с которого подкаст виден участницам. Загрузили
 * «сразу» — это время загрузки; запланировали — будущее время (в админке
 * вводится по Москве). До него подкаст не отдаётся ни в клубе, ни ссылкой
 * на аудио. Пуш о запланированном подкасте уходит в момент публикации:
 * pushPending = true, планировщик раз в минуту находит наступившие,
 * атомарно снимает флаг (pushSentAt) и рассылает — пуш не уходит дважды.
 */

/** Опубликован ли подкаст к моменту now. */
function isPodcastPublished(p, now = new Date()) {
  if (!p) {return false;}
  const t = p.publishedAt ? new Date(p.publishedAt).getTime() : 0;
  return Number.isNaN(t) || t <= now.getTime();
}

function podcastPushPayload(club, podcast) {
  return {
    title: 'Новый подкаст Анны',
    body: podcast.title,
    data: {
      type: 'club_podcast',
      clubMonthId: String(club._id),
      podcastId: String(podcast._id),
    },
    threadId: `club-${String(club._id)}`,
  };
}

// Пуш о новом подкасте тем, кто видит клуб (настройка «Новые аудио»).
async function notifyPodcast(club, podcast) {
  try {
    const readers = await findClubReaders(club);
    const r = await pushService.sendToUsers(
      readers,
      podcastPushPayload(club, podcast),
      'newAudio'
    );
    logger.info('Подкаст: пуш отправлен', {
      clubId: String(club._id),
      recipients: r.total,
      sent: r.sent,
    });
    return r;
  } catch (err) {
    logger.error('Подкаст: пуш не отправлен', { error: err.message });
    return null;
  }
}

/**
 * Пуши запланированных подкастов, время которых наступило.
 * @returns {Promise<number>} сколько подкастов разослано
 */
async function sendDuePodcastPushes(now = new Date()) {
  const clubs = await ClubMonth.find({
    podcasts: { $elemMatch: { pushPending: true, publishedAt: { $lte: now } } },
  }).lean();
  let done = 0;
  for (const club of clubs || []) {
    const due = (club.podcasts || []).filter(
      (p) => p.pushPending && isPodcastPublished(p, now)
    );
    for (const podcast of due) {
      // Флаг снимаем ДО рассылки и только если его никто не снял раньше.
      // eslint-disable-next-line no-await-in-loop
      const mark = await ClubMonth.updateOne(
        {
          _id: club._id,
          podcasts: { $elemMatch: { _id: podcast._id, pushPending: true } },
        },
        { $set: { 'podcasts.$.pushPending': false, 'podcasts.$.pushSentAt': now } }
      );
      if (!mark || !mark.modifiedCount) {
        // eslint-disable-next-line no-continue
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      await notifyPodcast(club, podcast);
      done += 1;
    }
  }
  return done;
}

module.exports = {
  isPodcastPublished,
  podcastPushPayload,
  notifyPodcast,
  sendDuePodcastPushes,
};
