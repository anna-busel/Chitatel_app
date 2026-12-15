const cron = require('node-cron');
const logger = require('../config/logger');
const pushService = require('../services/push.service');
const { thoughtForDate } = require('../services/thought.service');
const { getReminderSetting, reminderCron } = require('../services/reminder.service');
const { takeNextText } = require('../services/reminder-text.service');
const { getNotif } = require('../services/notification-setting.service');
const { scheduleMeetingReminders } = require('./meeting-reminders');
const { schedulePodcastPublish } = require('./podcast-publish');
const { sendDailyDigest } = require('../services/club-chat-push.service');
const { sendQaDigest } = require('../services/qa-digest.service');
const streakService = require('../services/streak.service');

// Час дайджеста вопросов Анне по Москве (UPDATES-PLAN D6). Env
// QA_DIGEST_HOUR_MSK (0..23), по умолчанию 10:00 — время ждёт подтверждения
// Анны, поэтому вынесено в env, а не зашито.
const QA_DIGEST_HOUR_DEFAULT = 10;
function qaDigestHour(env = process.env) {
  const h = parseInt(env.QA_DIGEST_HOUR_MSK, 10);
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : QA_DIGEST_HOUR_DEFAULT;
}

/**
 * Планировщик push по расписанию (MASTER 7.9).
 * Вызывается один раз при старте сервера (server.js).
 *
 * Задача 1: напоминание записать цитату. Время и дни берутся из БД
 * (ReminderSetting) и редактируются в админке (раздел «Уведомления»). При
 * сохранении в админке cron перепланируется на лету (reloadReminder).
 * Текст с 03.10.2026 — следующий по очереди из списка ReminderText
 * (services/reminder-text.service), список правится в админке. Пока список
 * пуст, уходит одиночный ReminderSetting.body — прежнее поведение.
 * Задача 2: мысль дня — ежедневно 10:00. Текст из общего источника
 * thoughtForDate (services/thought.service), поэтому пуш всегда совпадает с
 * карточкой «Мысль дня» на главной.
 *
 * Всё по Москве (Europe/Moscow) — аудитория клуба РФ/РБ. Пуш по локальному
 * времени пользователя потребовал бы хранить его часовой пояс и слать почасово
 * с фильтром — отдельная задача, не для MVP.
 *
 * ⚠️ PM2 — строго fork mode, 1 инстанс, иначе cron задвоится.
 */

// Ссылки на текущие cron-задачи — чтобы останавливать и пересоздавать при
// смене расписания из админки (по одной на процесс).
let reminderTask = null;
let dailyQuoteTask = null;

/**
 * (Пере)создать cron напоминания из текущей настройки БД. Текст и флаг enabled
 * дополнительно перечитываются в момент срабатывания — чтобы правка текста/
 * выключения применялась мгновенно даже без перепланирования.
 */
async function scheduleReminder() {
  const setting = await getReminderSetting();

  if (reminderTask) {
    reminderTask.stop();
    reminderTask = null;
  }

  const expr = reminderCron(setting);
  reminderTask = cron.schedule(
    expr,
    () => {
      getReminderSetting()
        .then(async (cur) => {
          if (!cur.enabled) return null;
          // Следующий текст по очереди; список пуст — старый одиночный body.
          // takeNextText сдвигает курсор, поэтому зовём его ПОСЛЕ проверки
          // enabled: у выключенного напоминания очередь стоять не должна.
          const next = await takeNextText();
          return pushService.broadcast(
            { audience: 'all' },
            {
              title: cur.title || 'ЧИТАТЕЛЬ',
              body: next || cur.body,
              data: { type: 'reminder_quote' },
            },
            'reminders'
          );
        })
        .catch((err) => {
          logger.error('Push reminder cron error', { message: err.message });
        });
    },
    { timezone: 'Europe/Moscow' }
  );

  logger.info(
    `Reminder cron scheduled: \"${expr}\" (enabled=${setting.enabled}) Europe/Moscow`
  );
}

/**
 * Пересоздать напоминание после правки настройки в админке (вызывается из
 * routes/admin-notifications.js). Живёт в том же процессе — прямой вызов.
 */
async function reloadReminder() {
  await scheduleReminder();
}

/**
 * (Пере)создать cron мысли дня из редактируемой настройки (notification-setting:
 * daily_quote — время, заголовок, вкл/выкл). Тело — сама мысль дня из общего
 * источника thoughtForDate, поэтому пуш совпадает с карточкой на главной.
 * Заголовок и enabled перечитываются в момент срабатывания — мгновенная правка.
 */
async function scheduleDailyQuote() {
  const n = await getNotif('daily_quote');

  if (dailyQuoteTask) {
    dailyQuoteTask.stop();
    dailyQuoteTask = null;
  }

  const expr = `${n.minute} ${n.hour} * * *`;
  dailyQuoteTask = cron.schedule(
    expr,
    () => {
      // thoughtForDate асинхронна (список в БД, config/daily-thoughts — фолбэк).
      Promise.all([thoughtForDate(Date.now()), getNotif('daily_quote')])
        .then(([{ text }, cur]) => {
          if (!cur.enabled) return null;
          return pushService.broadcast(
            { audience: 'all' },
            {
              title: cur.title || 'Мысль дня',
              body: text,
              data: { type: 'daily_quote' },
            },
            'dailyQuote'
          );
        })
        .catch((err) => {
          logger.error('Push daily-quote cron error', { message: err.message });
        });
    },
    { timezone: 'Europe/Moscow' }
  );

  logger.info(
    `Daily-quote cron scheduled: \"${expr}\" (enabled=${n.enabled}) Europe/Moscow`
  );
}

/**
 * Пересоздать мысль дня после правки настройки в админке (вызывается из
 * routes/admin-notifications.js). Тот же процесс — прямой вызов.
 */
async function reloadDailyQuote() {
  await scheduleDailyQuote();
}

/**
 * Вечерняя сводка чата клуба (решение Анны 07.11.2026): 21:00 по Москве,
 * «За сегодня в чате N новых сообщений» всем, кто читает текущий клуб.
 * N = 0 → не шлём. Повтор при рестарте отсекает ClubMonth.lastDigestAt.
 */
function scheduleClubChatDigest() {
  cron.schedule(
    '0 21 * * *',
    () => {
      sendDailyDigest().catch((err) => {
        logger.error('Club chat digest cron error', { message: err.message });
      });
    },
    { timezone: 'Europe/Moscow' }
  );
  logger.info('Club chat digest cron scheduled: "0 21 * * *" Europe/Moscow');
}

/**
 * Дайджест новых вопросов Анне (UPDATES-PLAN D6): раз в день в
 * QA_DIGEST_HOUR_MSK:00 по Москве, если за 24 часа есть новые вопросы.
 * Повтор при рестарте отсекает ClubMonth.lastQaDigestAt (qa-digest.service).
 */
function scheduleQaDigest() {
  const expr = `0 ${qaDigestHour()} * * *`;
  cron.schedule(
    expr,
    () => {
      sendQaDigest().catch((err) => {
        logger.error('Q&A digest cron error', { message: err.message });
      });
    },
    { timezone: 'Europe/Moscow' }
  );
  logger.info(`Q&A digest cron scheduled: "${expr}" Europe/Moscow`);
}

/**
 * Серия (UPDATES-PLAN I4, I5, 10.12.2026). Каждый час в :00 (UTC — у каждой
 * участницы свой пояс, поэтому не раз в сутки по Москве):
 * 1) ночной пересчёт — у кого прошла полночь, пропущенный день закрывается
 *    заморозкой или серия сбрасывается (повторные запуски ничего не меняют);
 * 2) вечерний пуш серии тем, у кого сейчас STREAK_PUSH_HOUR (20) по их поясу.
 * Сначала пересчёт — чтобы не напомнить о серии, которая уже сгорела.
 */
async function runStreakHour(now = new Date()) {
  try {
    const r = await streakService.runNightly(now);
    if (r.frozen || r.reset) {
      logger.info('Streak nightly', r);
    }
  } catch (err) {
    logger.error('Streak nightly cron error', { message: err.message });
  }
  try {
    const p = await streakService.sendEveningPush(now);
    if (p.sent) {
      logger.info('Streak evening push', p);
    }
  } catch (err) {
    logger.error('Streak push cron error', { message: err.message });
  }
}

function scheduleStreak() {
  cron.schedule('0 * * * *', () => { runStreakHour(); }, { timezone: 'UTC' });
  logger.info(`Streak cron scheduled: "0 * * * *" UTC (push at ${streakService.streakPushHour()}:00 local)`);
}

const schedulePushJobs = async () => {
  // Напоминание записать цитату — из настройки БД (редактируется в админке).
  try {
    await scheduleReminder();
  } catch (err) {
    logger.error('Reminder initial schedule error', { message: err.message });
  }

  // Мысль дня — расписание из настройки БД (редактируется в админке). Гейт
  // dailyQuote; в ленту не пишем (broadcast) — массовая рассылка, не история.
  try {
    await scheduleDailyQuote();
  } catch (err) {
    logger.error('Daily-quote initial schedule error', { message: err.message });
  }

  // Напоминание за час до встречи Тарифа 2 (UPDATES-PLAN M).
  try {
    scheduleMeetingReminders();
  } catch (err) {
    logger.error('Meeting reminders schedule error', { message: err.message });
  }

  // Пуши запланированных подкастов (UPDATES-PLAN PS).
  try {
    schedulePodcastPublish();
  } catch (err) {
    logger.error('Podcast publish schedule error', { message: err.message });
  }

  // Вечерняя сводка чата клуба (UPDATES-PLAN U).
  try {
    scheduleClubChatDigest();
  } catch (err) {
    logger.error('Club chat digest schedule error', { message: err.message });
  }

  // Дайджест новых вопросов Анне (UPDATES-PLAN D6).
  try {
    scheduleQaDigest();
  } catch (err) {
    logger.error('Q&A digest schedule error', { message: err.message });
  }

  // Серия: ночной пересчёт и вечерний пуш (UPDATES-PLAN I4, I5).
  try {
    scheduleStreak();
  } catch (err) {
    logger.error('Streak schedule error', { message: err.message });
  }

  logger.info(
    'Push cron scheduled (reminder + daily quote configurable; Europe/Moscow)'
  );
};

module.exports = { schedulePushJobs, reloadReminder, reloadDailyQuote, qaDigestHour, runStreakHour };
