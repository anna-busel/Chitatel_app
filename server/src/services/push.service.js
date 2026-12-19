const config = require('../config');
const logger = require('../config/logger');
const User = require('../models/User');
const Notification = require('../models/Notification');
const fcm = require('./fcm.service');
const { hasTier2ForClub, clubMonthKey } = require('../middleware/subscription');

/**
 * Отправка push: iOS — APNs (MASTER 7.9), token-based (.p8); Android — FCM
 * HTTP v1 (fcm.service.js, задача C2 ANDROID-PLAN, 16.10.2026). Каждое
 * устройство из User.devices получает пуш через свою платформу; у кого
 * iPhone и андроид — получит на оба.
 *
 * ⚠️ 09.09.2026 (задача C1): токены переехали из одного поля User.pushToken в
 * список User.devices [{token, platform, updatedAt}]. Устаревшее поле
 * ЧИТАЕТСЯ как запасной источник iOS-токена, поэтому пуши на iPhone работают
 * и до прогона scripts/migrate-push-devices.js, и если код откатят назад.
 *
 * Перед каждой отправкой проверяем user.pushSettings[settingKey] — если тип
 * выключен пользователем (экран 4.31), не шлём. settingKey=null → системная/
 * ручная отправка, настройками не гейтится.
 */

// Пакет apn (node-apn) грузим лениво и в try/catch: если он ещё не установлен
// (деплой без `npm install`), сервер не должен падать — push просто отключается.
let apn = null;
try {
  // eslint-disable-next-line global-require
  apn = require('apn');
} catch (err) {
  logger.warn('Пакет apn не установлен — push отключён (нужен npm install)');
}

let provider = null;
let providerInitTried = false;

// Типы, которые сохраняются в ленту уведомлений (4.30) при отправке.
// Персональные события + новости — да; массовые напоминания — нет (шум).
const PERSIST_TYPES = new Set([
  // Друзья (F3, 27.11.2026): заявка и «приняла заявку» — в ленту.
  'friend_request',
  'friend_accepted',
  // Подписки (19.12.2026): «подписалась на вас» — в ленту.
  'new_follower',
  'ai_ready',
  'weekly_report',
  'monthly_report',
  'chat_reply',
  'mention',
  'qa_answer',
  'new_audio',
  'news',
  // Тариф 2: напоминание о встрече — и в ленту, чтобы не потерялось, если пуш
  // пришёл при открытом приложении или его смахнули (01.11.2026).
  'club_meeting',
]);

// Поля пользователя, нужные для отправки. pushToken — устаревший запасной
// источник токена, см. комментарий в шапке.
const PUSH_FIELDS = 'devices pushToken pushSettings isDeleted';

// Поля для hasTier2ForClub (рассылка участницам Тарифа 2).
const TIER2_FIELDS =
  'subscriptionStatus subscriptionPlan subscriptionExpiresAt gracePeriodExpiresAt ' +
  'clubMonthsEntitled tier2MonthsEntitled role isBanned mutedUntil';

// Условие «есть куда слать пуш»: любое устройство в devices (iOS или
// Android) ИЛИ устаревшее iOS-поле pushToken.
const HAS_DEVICE = {
  $or: [
    { 'devices.0': { $exists: true } },
    { pushToken: { $exists: true, $nin: [null, ''] } },
  ],
};

/**
 * Ленивая инициализация APNs-провайдера. Возвращает null, если apn не
 * установлен или не заданы env — тогда отправка тихо пропускается.
 */
const getProvider = () => {
  if (providerInitTried) return provider;
  providerInitTried = true;

  if (!apn) return null;

  const { keyPath, keyId, teamId } = config.apns;
  if (!keyPath || !keyId || !teamId) {
    logger.warn(
      'APNs не настроен (APNS_KEY_PATH/APNS_KEY_ID/APNS_TEAM_ID) — push отключён'
    );
    return null;
  }

  try {
    provider = new apn.Provider({
      token: { key: keyPath, keyId, teamId },
      production: config.apns.production,
    });
    logger.info('APNs provider инициализирован', {
      production: config.apns.production,
      bundleId: config.apns.bundleId,
    });
  } catch (err) {
    logger.error('APNs provider не инициализировался', { message: err.message });
    provider = null;
  }

  return provider;
};

/** Собирает apn.Notification из полезной нагрузки. */
const buildNotification = ({ title, body, data, threadId }) => {
  const note = new apn.Notification();
  note.topic = config.apns.bundleId;
  note.alert = { title, body };
  note.sound = 'default';
  note.pushType = 'alert';
  // Живёт сутки: если устройство офлайн, APNs подержит и доставит позже.
  note.expiry = Math.floor(Date.now() / 1000) + 24 * 3600;
  if (data) note.payload = data;
  // Группировка в одну стопку на экране блокировки (aps.thread-id) — пуши
  // чата одного клуба (club-chat-push.service, 15.11.2026).
  if (threadId) {note.threadId = String(threadId);}
  return note;
};

/**
 * APNs-токены пользователя: устройства с platform === 'ios' плюс устаревшее
 * поле pushToken, если оно ещё не попало в devices. Дубли снимаются.
 * Android-токены сюда НЕ попадают — их шлёт FCM (androidTokensOf ниже).
 */
const iosTokensOf = (user) => {
  const tokens = [];
  if (user && Array.isArray(user.devices)) {
    for (const device of user.devices) {
      if (device && device.platform === 'ios' && device.token) {
        if (!tokens.includes(device.token)) tokens.push(device.token);
      }
    }
  }
  if (user && user.pushToken && !tokens.includes(user.pushToken)) {
    tokens.push(user.pushToken);
  }
  return tokens;
};

/** FCM-токены пользователя: устройства с platform === 'android'. */
const androidTokensOf = (user) => {
  const tokens = [];
  if (user && Array.isArray(user.devices)) {
    for (const device of user.devices) {
      if (device && device.platform === 'android' && device.token) {
        if (!tokens.includes(device.token)) tokens.push(device.token);
      }
    }
  }
  return tokens;
};

/**
 * Можно ли слать этому пользователю данный тип.
 * settingKey — ключ user.pushSettings; null → не гейтить.
 */
const isAllowed = (user, settingKey) => {
  if (!user || user.isDeleted) return false;
  if (iosTokensOf(user).length === 0 && androidTokensOf(user).length === 0) {
    return false;
  }
  if (
    settingKey &&
    user.pushSettings &&
    user.pushSettings[settingKey] === false
  ) {
    return false;
  }
  return true;
};

// Мёртвые токены APNs (и FCM, см. deliverAndroid) — стираем у юзера,
// чтобы не слать впустую.
const DEAD_REASONS = ['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic'];

/** Забыть мёртвые токены: и в devices, и в устаревшем поле. */
const forgetTokens = async (tokens) => {
  if (!tokens || tokens.length === 0) return;
  await User.updateMany(
    { 'devices.token': { $in: tokens } },
    { $pull: { devices: { token: { $in: tokens } } } }
  );
  await User.updateMany(
    { pushToken: { $in: tokens } },
    { $unset: { pushToken: '' } }
  );
};

/** Android: доставка через FCM + очистка мёртвых токенов. */
const deliverAndroid = async (tokens, payload) => {
  if (tokens.length === 0) return 0;
  const { sent, dead } = await fcm.sendToTokens(tokens, payload);
  if (dead.length > 0) await forgetTokens(dead);
  return sent;
};

/** Доставка на все устройства юзера: iOS (APNs) и Android (FCM). */
const deliver = async (user, payload) => {
  const [ios, android] = await Promise.all([
    deliverIos(user, payload),
    deliverAndroid(androidTokensOf(user), payload).catch((err) => {
      logger.error('FCM send исключение', {
        userId: String(user._id),
        message: err.message,
      });
      return 0;
    }),
  ]);
  return ios || android > 0;
};

/** Низкоуровневая доставка на все iOS-токены юзера + очистка мёртвых. */
const deliverIos = async (user, payload) => {
  const p = getProvider();
  if (!p) return false;

  const tokens = iosTokensOf(user);
  if (tokens.length === 0) return false;

  try {
    const result = await p.send(buildNotification(payload), tokens);

    const failed = result.failed || [];
    if (failed.length > 0) {
      const fail = failed[0];
      const reason =
        (fail.response && fail.response.reason) ||
        (fail.error && fail.error.message) ||
        'unknown';
      logger.warn('APNs доставка не удалась', {
        userId: String(user._id),
        failed: failed.length,
        reason,
      });

      const dead = failed
        .filter((f) => f.response && DEAD_REASONS.includes(f.response.reason))
        .map((f) => f.device)
        .filter(Boolean);
      if (dead.length > 0) await forgetTokens(dead);
    }

    return (result.sent || []).length > 0;
  } catch (err) {
    logger.error('APNs send исключение', {
      userId: String(user._id),
      message: err.message,
    });
    return false;
  }
};

/**
 * Массовая доставка: пачками по 100 токенов одним provider.send (node-apn
 * принимает массив токенов). Мёртвые токены снимаем у юзеров через updateMany.
 * @param {Array<{_id, devices, pushToken}>} users - уже отфильтрованные isAllowed
 * @param {{title, body, data?}} payload
 * @returns {Promise<number>} число успешно доставленных
 */
const deliverMany = async (users, payload) => {
  if (users.length === 0) return 0;

  // Android — FCM, отдельным списком токенов.
  const androidTokens = [];
  for (const user of users) {
    for (const token of androidTokensOf(user)) {
      if (!androidTokens.includes(token)) androidTokens.push(token);
    }
  }
  let androidSent = 0;
  try {
    androidSent = await deliverAndroid(androidTokens, payload);
  } catch (err) {
    logger.error('FCM send (пачка) исключение', { message: err.message });
  }

  return androidSent + (await deliverManyIos(users, payload));
};

/** iOS-часть массовой доставки (APNs). */
const deliverManyIos = async (users, payload) => {
  const p = getProvider();
  if (!p || users.length === 0) return 0;

  const tokens = [];
  for (const user of users) {
    for (const token of iosTokensOf(user)) {
      if (!tokens.includes(token)) tokens.push(token);
    }
  }
  if (tokens.length === 0) return 0;

  const CHUNK = 100;
  let sent = 0;
  const note = buildNotification(payload);

  for (let i = 0; i < tokens.length; i += CHUNK) {
    const chunk = tokens.slice(i, i + CHUNK);
    try {
      // eslint-disable-next-line no-await-in-loop
      const result = await p.send(note, chunk);
      sent += (result.sent || []).length;

      const failed = result.failed || [];
      if (failed.length > 0) {
        const dead = failed
          .filter((f) => f.response && DEAD_REASONS.includes(f.response.reason))
          .map((f) => f.device)
          .filter(Boolean);
        logger.warn('APNs пачка: часть не доставлена', {
          failed: failed.length,
          dead: dead.length,
          reason:
            (failed[0].response && failed[0].response.reason) ||
            (failed[0].error && failed[0].error.message) ||
            'unknown',
        });
        if (dead.length > 0) {
          // eslint-disable-next-line no-await-in-loop
          await forgetTokens(dead);
        }
      }
    } catch (err) {
      logger.error('APNs send (пачка) исключение', { message: err.message });
    }
  }
  return sent;
};

/**
 * Отправить одному пользователю по id.
 * Значимые персональные типы (PERSIST_TYPES) сохраняются в ленту 4.30
 * НЕЗАВИСИМО от push-разрешения и наличия токена (лента = история).
 *
 * @param {string} userId
 * @param {{title:string, body:string, data?:object}} payload
 * @param {string|null} settingKey - ключ pushSettings или null
 */
const sendToUser = async (userId, payload, settingKey = null) => {
  const type = payload.data && payload.data.type;
  if (type && PERSIST_TYPES.has(type)) {
    try {
      await Notification.create({
        userId,
        type,
        title: payload.title,
        body: payload.body,
        data: payload.data || {},
      });
    } catch (err) {
      logger.warn('Не удалось сохранить уведомление в ленту', { message: err.message });
    }
  }

  const user = await User.findById(userId).select(PUSH_FIELDS).lean();
  if (!isAllowed(user, settingKey)) return false;
  return deliver(user, payload);
};

/**
 * Рассылка сегменту (в ленту НЕ пишется).
 * @param {{audience?: 'all'|'subscribers'}} opts
 * @param {{title:string, body:string, data?:object}} payload
 * @param {string|null} settingKey
 */
const broadcast = async ({ audience = 'all' } = {}, payload, settingKey = null) => {
  const filter = {
    ...HAS_DEVICE,
    isDeleted: { $ne: true },
  };
  if (audience === 'subscribers') {
    filter.subscriptionStatus = { $in: ['basic', 'premium'] };
    filter.subscriptionExpiresAt = { $gt: new Date() };
  }

  const users = await User.find(filter).select(PUSH_FIELDS).lean();

  const recipients = users.filter((u) => isAllowed(u, settingKey));
  const sent = await deliverMany(recipients, payload);

  logger.info('Push broadcast завершён', {
    audience,
    total: users.length,
    sent,
  });
  return { total: users.length, sent };
};

/**
 * Пуш уже выбранному списку пользователей (в ленту НЕ пишется — как
 * broadcast). Каждому — с проверкой isAllowed(settingKey), доставка пачками
 * (deliverMany: APNs по 100 токенов, FCM своим пулом). Пуши чата клуба
 * (services/club-chat-push.service.js, решение Анны 07.11.2026).
 * @param {Array<{_id, devices, pushToken, pushSettings, isDeleted}>} users
 * @returns {Promise<{total:number, sent:number}>}
 */
const sendToUsers = async (users, payload, settingKey = null) => {
  const recipients = (users || []).filter((u) => isAllowed(u, settingKey));
  const sent = await deliverMany(recipients, payload);
  return { total: recipients.length, sent };
};

/**
 * Оставить у пользователя только устройства одной платформы — чтобы новость
 * «только iPhone» не ушла на его же андроид (и наоборот). Чистая функция.
 * platform: 'all' | 'ios' | 'android'.
 */
const onlyPlatform = (user, platform) => {
  if (!platform || platform === 'all') return user;
  return {
    ...user,
    devices: (user.devices || []).filter((d) => d && d.platform === platform),
    // pushToken — устаревшее поле iOS-токена (см. iosTokensOf).
    pushToken: platform === 'ios' ? user.pushToken : null,
  };
};

/** Есть ли у пользователя устройство нужной платформы. Чистая функция. */
const hasPlatform = (user, platform) => {
  if (!platform || platform === 'all') return true;
  if (platform === 'ios') return iosTokensOf(user).length > 0;
  if (platform === 'android') return androidTokensOf(user).length > 0;
  return false;
};

/**
 * Новости/анонсы (админ). В отличие от broadcast, ПИШЕТСЯ в ленту 4.30 всем
 * адресатам (лента = история, независимо от push-разрешения и токена), а push
 * шлётся только тем, у кого включена настройка news и есть токен.
 *
 * Фильтры (03.11.2026):
 * - audience 'tier2' — участницы с Тарифом 2 на клуб tier2Club (текущий месяц).
 *   Это служебное сообщение по оплаченной услуге (ссылка на встречу), а не
 *   реклама: уходит без оглядки на настройку «Новости», как и напоминание за
 *   час, и с типом club_meeting — тап открывает клуб с карточкой встречи;
 * - platform 'ios' | 'android' — только тем, у кого есть устройство этой
 *   платформы, и push только на него. Без устройства этой платформы человек
 *   в рассылку не попадает (и в ленту тоже).
 *
 * @param {{audience?: 'all'|'subscribers'|'season'|'tier2', platform?: 'all'|'ios'|'android',
 *   tier2Club?: object, title:string, body:string, data?:object}} opts
 * @returns {Promise<{total:number, persisted:number, sent:number}>}
 */
const sendNews = async ({
  audience = 'all',
  platform = 'all',
  tier2Club = null,
  title,
  body,
  data = {},
} = {}) => {
  const isTier2 = audience === 'tier2';
  const feedFilter = { isDeleted: { $ne: true } };
  if (audience === 'subscribers' || audience === 'season') {
    feedFilter.subscriptionStatus = { $in: ['basic', 'premium'] };
    feedFilter.subscriptionExpiresAt = { $gt: new Date() };
  }
  // 09.11.2026: участницы текущего сезона — активная подписка с планом season
  // (покупка club.basic.season или выдача сезона из админки/CRM ставят план).
  if (audience === 'season') {
    feedFilter.subscriptionPlan = 'season';
  }
  if (isTier2) {
    if (!tier2Club) return { total: 0, persisted: 0, sent: 0 };
    feedFilter.tier2MonthsEntitled = clubMonthKey(tier2Club);
    feedFilter.isBanned = { $ne: true };
  }

  const select = isTier2 ? '_id ' + PUSH_FIELDS + ' ' + TIER2_FIELDS : '_id ' + PUSH_FIELDS;
  let users = await User.find(feedFilter).select(select).lean();
  if (isTier2) {
    users = users.filter((u) => hasTier2ForClub(u, tier2Club, new Date()));
  }
  users = users.filter((u) => hasPlatform(u, platform)).map((u) => onlyPlatform(u, platform));

  const type = isTier2 ? 'club_meeting' : 'news';
  const payloadData = isTier2
    ? { ...data, type, clubMonthId: String(tier2Club._id) }
    : { ...data, type };

  // Пишем в ленту всем адресатам (история). ordered:false — один сбой не рушит пачку.
  if (users.length > 0) {
    try {
      await Notification.insertMany(
        users.map((u) => ({
          userId: u._id,
          type,
          title,
          body,
          data: payloadData,
        })),
        { ordered: false }
      );
    } catch (err) {
      logger.warn('Не удалось записать часть новостей в ленту', {
        message: err.message,
      });
    }
  }

  // Push — тем, у кого есть токен; обычные новости — ещё и с включённой настройкой news.
  const recipients = users.filter((u) => isAllowed(u, isTier2 ? null : 'news'));
  const sent = await deliverMany(recipients, { title, body, data: payloadData });

  logger.info('Push news завершён', {
    audience,
    platform,
    total: users.length,
    sent,
  });
  return { total: users.length, persisted: users.length, sent };
};

/* ------------------------------------------------------------------ *
 *          ПУШ О ПОКУПКЕ (UPDATES-PLAN K0–K3, 15.11.2026)             *
 * ------------------------------------------------------------------ */

const PURCHASE_TARGET_KINDS = ['book', 'club', 'season', 'paywall'];
const PURCHASE_AUDIENCES = [
  'all',
  'subscribers',
  'season',
  'no_current_club',
  'not_bought_book',
];

/**
 * data пуша о покупке — плоские строки (FCM принимает только строки, APNs
 * кладёт как есть): { type: 'purchase', targetKind, targetId? }.
 */
const purchaseData = (target) => {
  const data = { type: 'purchase', targetKind: String(target.kind) };
  if (target.id) {data.targetId = String(target.id);}
  return data;
};

/**
 * Фильтр Mongo адресатов пуша о покупке. Всегда — только включившие
 * «Предложения и акции» (pushSettings.offers === true, Apple 4.5.4).
 * - no_current_club — нет ключа текущего клуба в clubMonthsEntitled и не
 *   admin (currentClub null — клуба нет, доступа нет ни у кого из не-админов);
 * - not_bought_book — нет книги (bookId) в purchasedBooks.
 * Чистая функция.
 */
const purchaseFilter = ({ audience = 'all', currentClub = null, bookId = null, now = new Date() } = {}) => {
  const filter = {
    isDeleted: { $ne: true },
    'pushSettings.offers': true,
  };
  if (audience === 'subscribers' || audience === 'season') {
    filter.subscriptionStatus = { $in: ['basic', 'premium'] };
    filter.subscriptionExpiresAt = { $gt: now };
  }
  if (audience === 'season') {
    filter.subscriptionPlan = 'season';
  }
  if (audience === 'no_current_club') {
    filter.role = { $ne: 'admin' };
    if (currentClub) {filter.clubMonthsEntitled = { $ne: clubMonthKey(currentClub) };}
  }
  if (audience === 'not_bought_book') {
    filter.purchasedBooks = { $ne: bookId };
  }
  return filter;
};

/**
 * Разделить устройства пользователя под пуш о покупке (K3, Google Payments
 * policy): iPhone получает iosText, Android — только нейтральный androidText;
 * androidText пуст → на Android этот пуш не уходит вовсе. platform из
 * админки ('all'|'ios'|'android') сужает дополнительно.
 * @returns {{ios: object|null, android: object|null}} пользователь, урезанный
 *   до устройств одной платформы, или null — на эту платформу не слать
 */
const splitForPurchase = (user, { platform = 'all', hasAndroidText = false } = {}) => {
  const ios =
    platform !== 'android' && hasPlatform(user, 'ios') ? onlyPlatform(user, 'ios') : null;
  const android =
    platform !== 'ios' && hasAndroidText && hasPlatform(user, 'android')
      ? onlyPlatform(user, 'android')
      : null;
  return { ios, android };
};

/**
 * Пуш о покупке из админки (K1): цель target {kind, id?} → data.type
 * 'purchase'. Получатели — только с pushSettings.offers === true.
 *
 * Лента (колокольчик): запись получает тот, кому ушёл бы пуш; у кого есть
 * Android-устройство — только с нейтральным androidText (лента общая для
 * аккаунта и видна на андроиде), без androidText такой пользователь в ленту
 * не попадает. iPhone-only — с текстом для iPhone.
 *
 * @param {{audience?, platform?, target, currentClub?, bookId?, title, body, androidBody?}} opts
 * @returns {Promise<{total, ios, android, persisted, sent}>}
 */
const sendPurchase = async ({
  audience = 'all',
  platform = 'all',
  target,
  currentClub = null,
  bookId = null,
  title,
  body,
  androidBody = '',
} = {}) => {
  const now = new Date();
  const filter = purchaseFilter({ audience, currentClub, bookId, now });
  const users = await User.find(filter).select('_id ' + PUSH_FIELDS).lean();

  const androidText = (androidBody || '').trim();
  const data = purchaseData(target);
  const iosUsers = [];
  const androidUsers = [];
  const feed = [];
  for (const u of users) {
    if (!isAllowed(u, 'offers')) {continue;}
    const parts = splitForPurchase(u, { platform, hasAndroidText: !!androidText });
    if (parts.ios) {iosUsers.push(parts.ios);}
    if (parts.android) {androidUsers.push(parts.android);}
    if (!parts.ios && !parts.android) {continue;}
    if (hasPlatform(u, 'android')) {
      if (androidText) {feed.push({ userId: u._id, type: 'purchase', title, body: androidText, data });}
    } else {
      feed.push({ userId: u._id, type: 'purchase', title, body, data });
    }
  }

  if (feed.length > 0) {
    try {
      await Notification.insertMany(feed, { ordered: false });
    } catch (err) {
      logger.warn('Не удалось записать часть пушей о покупке в ленту', {
        message: err.message,
      });
    }
  }

  const sentIos = await deliverMany(iosUsers, { title, body, data });
  const sentAndroid = androidUsers.length
    ? await deliverMany(androidUsers, { title, body: androidText, data })
    : 0;

  const total = new Set([...iosUsers, ...androidUsers].map((u) => String(u._id))).size;
  logger.info('Push purchase завершён', {
    audience,
    platform,
    targetKind: target.kind,
    total,
    ios: iosUsers.length,
    android: androidUsers.length,
    sent: sentIos + sentAndroid,
  });
  return {
    total,
    ios: iosUsers.length,
    android: androidUsers.length,
    persisted: feed.length,
    sent: sentIos + sentAndroid,
  };
};

/**
 * Оценка числа адресатов рассылки (для мгновенного ответа админке, пока
 * broadcast идёт в фоне). Тот же фильтр, что и в broadcast.
 */
const countBroadcastRecipients = async ({ audience = 'all' } = {}) => {
  const filter = {
    ...HAS_DEVICE,
    isDeleted: { $ne: true },
  };
  if (audience === 'subscribers') {
    filter.subscriptionStatus = { $in: ['basic', 'premium'] };
    filter.subscriptionExpiresAt = { $gt: new Date() };
  }
  return User.countDocuments(filter);
};

module.exports = {
  sendToUser,
  broadcast,
  sendToUsers,
  sendNews,
  countBroadcastRecipients,
  onlyPlatform,
  hasPlatform,
  sendPurchase,
  purchaseFilter,
  purchaseData,
  splitForPurchase,
  PURCHASE_TARGET_KINDS,
  PURCHASE_AUDIENCES,
};
