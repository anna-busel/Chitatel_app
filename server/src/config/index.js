const dotenv = require('dotenv');

dotenv.config();

const config = {
  port: parseInt(process.env.PORT, 10) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  mongoUri: process.env.MONGO_URI || 'mongodb://localhost:27017/chitatel',
  publicBaseUrl: process.env.PUBLIC_BASE_URL || 'http://localhost:3000',

  jwt: {
    secret: process.env.JWT_SECRET || 'dev-jwt-secret',
    refreshSecret: process.env.JWT_REFRESH_SECRET || 'dev-refresh-secret',
    accessExpiresIn: '15m',
    refreshExpiresIn: '30d',
  },

  apple: {
    clientId: process.env.APPLE_CLIENT_ID || 'app.chitatel.ios',
    // bundleId для верификации чеков (совпадает с App ID / clientId)
    bundleId:
      process.env.APPLE_BUNDLE_ID ||
      process.env.APPLE_CLIENT_ID ||
      'app.chitatel.ios',
    teamId: process.env.APPLE_TEAM_ID || '',
    keyId: process.env.APPLE_KEY_ID || '',
    privateKeyPath: process.env.APPLE_PRIVATE_KEY_PATH || '',

    // Верификация покупок / App Store Server API (задача 3.3).
    // issuerId/keyId/ключ — из App Store Connect → Users and Access →
    // Integrations → In-App Purchase (роль Admin, заказывает Анна, Фаза 7).
    issuerId: process.env.APPLE_ISSUER_ID || '',
    // Числовой Apple ID приложения (App Store Connect → App Information).
    // Обязателен для Production-верификации; в sandbox можно пусто.
    appAppleId: process.env.APPLE_APP_APPLE_ID
      ? parseInt(process.env.APPLE_APP_APPLE_ID, 10)
      : null,
    // 'sandbox' | 'production'
    environment: process.env.APPLE_ENVIRONMENT || 'sandbox',
    // Папка с корневыми сертификатами Apple PKI (.cer/.pem) для проверки подписи.
    // Скачать: https://www.apple.com/certificateauthority/ (Apple Root CA).
    rootCertsPath: process.env.APPLE_ROOT_CERTS_PATH || '',
  },

  // APNs для push-уведомлений (задача 6.1). Token-based (.p8), отдельный ключ —
  // НЕ тот, что для Sign in with Apple (apple.keyId). Создаётся в Apple Developer
  // → Keys → Apple Push Notification service (APNs). Файл .p8 лежит вне репо,
  // chmod 600. teamId можно переиспользовать из APPLE_TEAM_ID.
  apns: {
    keyId: process.env.APNS_KEY_ID || '',
    teamId: process.env.APNS_TEAM_ID || process.env.APPLE_TEAM_ID || '',
    keyPath: process.env.APNS_KEY_PATH || '',
    bundleId:
      process.env.APNS_BUNDLE_ID ||
      process.env.APPLE_BUNDLE_ID ||
      process.env.APPLE_CLIENT_ID ||
      'app.chitatel.ios',
    // true → продовый шлюз APNs. Для TestFlight/разработки — false (sandbox).
    production: process.env.APNS_PRODUCTION === 'true',
  },

  // Вход через Google (MASTER 7.4). Клиентов OAuth ДВА, по одному на платформу,
  // и оба должны приниматься как допустимый получатель (`aud`) idToken:
  //   GOOGLE_CLIENT_ID        — клиент типа iOS (зашит в приложении как
  //     clientId; кнопка на iOS пока скрыта, но токен от неё должен проходить);
  //   GOOGLE_SERVER_CLIENT_ID — клиент типа Web. На Android он передаётся в
  //     GoogleSignIn как serverClientId и становится `aud` выданного токена
  //     (задача B1 ANDROID-PLAN, 29.09.2026).
  // Пустые значения просто не попадают в список; если список пуст — вход через
  // Google отвечает 401, всё остальное работает как прежде.
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    serverClientId: process.env.GOOGLE_SERVER_CLIENT_ID || '',
    clientIds: [
      process.env.GOOGLE_CLIENT_ID || '',
      process.env.GOOGLE_SERVER_CLIENT_ID || '',
    ].filter(Boolean),
  },

  // Google Play Developer API — проверка покупок Android (задача E4
  // ANDROID-PLAN). Сервисный аккаунт заводится в Google Cloud и получает
  // доступ в Play Console → Users and permissions.
  //   GOOGLE_PLAY_KEY_PATH — JSON-ключ сервисного аккаунта, лежит ВНЕ репо,
  //     chmod 600 (как apple/apns-ключи);
  //   GOOGLE_PLAY_PACKAGE  — applicationId приложения (app.chitatel);
  //   GOOGLE_RTDN_SECRET   — общий секрет в URL вебхука Pub/Sub, которым Google
  //     присылает уведомления о продлениях и возвратах (routes/webhooks.js).
  // Пока не заданы — верификация покупок Google отвечает 503, всё остальное
  // (включая покупки Apple) работает как прежде.
  googlePlay: {
    keyPath: process.env.GOOGLE_PLAY_KEY_PATH || '',
    packageName: process.env.GOOGLE_PLAY_PACKAGE || '',
    rtdnSecret: process.env.GOOGLE_RTDN_SECRET || '',
  },

  // FCM — пуши на Android (задача C2 ANDROID-PLAN). Отправка через HTTP v1
  // API (google-auth-library уже в проекте, firebase-admin не нужен).
  //   FCM_SERVICE_ACCOUNT_PATH — JSON-ключ сервисного аккаунта проекта
  //     Firebase (Project settings → Service accounts → Generate new private
  //     key). Лежит ВНЕ репо, chmod 600. project_id берётся из самого файла.
  // Пока не задан — Android-пуши тихо пропускаются, iOS работает как прежде.
  fcm: {
    serviceAccountPath: process.env.FCM_SERVICE_ACCOUNT_PATH || '',
  },

  openai: {
    apiKey: process.env.OPENAI_API_KEY || '',
  },

  audio: {
    // HMAC-ключ для подписи временных URL
    secret: process.env.AUDIO_SECRET || 'dev-audio-secret-CHANGE-IN-PROD-min-32-chars',
    // Корневая папка с MP3 на файловой системе
    basePath: process.env.AUDIO_BASE_PATH || '/var/audio/chitatel',
    // Срок действия signed URL в секундах (1 час по умолчанию)
    urlTtlSeconds: parseInt(process.env.AUDIO_URL_TTL_SECONDS, 10) || 3600,
  },

  admin: {
    email: process.env.ADMIN_EMAIL || 'anna@chitatel.app',
  },

  // Почта: код восстановления пароля (UPDATES-PLAN P1, 05.11.2026).
  // Ящик support.chitatel@gmail.com, SMTP_PASS — пароль приложения Google
  // (не пароль от ящика). Пока SMTP_USER/SMTP_PASS не заданы, письма не
  // уходят (warn в лог), сервер и остальные ручки работают как прежде.
  // Порт 465 — SSL сразу (secure), 587 — STARTTLS.
  smtp: {
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: parseInt(process.env.SMTP_PORT, 10) || 465,
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || 'ЧИТАТЕЛЬ <support.chitatel@gmail.com>',
  },

  // Почта CRM (CRM-PLAN F1–F3, 01.12.2026): письма клиенткам клуба от
  // club@annabusel.org. Отдельно от smtp выше (там письма приложения).
  // Любой сервис с SMTP (Amazon SES, Яндекс Postbox, Unisender Go, Mailtrap):
  // меняется переменными, код не трогаем. Не задано — письма не уходят,
  // отправка пишется в CrmSend со статусом 'skipped'.
  crmMail: {
    host: process.env.CRM_SMTP_HOST || '',
    port: parseInt(process.env.CRM_SMTP_PORT, 10) || 465,
    user: process.env.CRM_SMTP_USER || '',
    pass: process.env.CRM_SMTP_PASS || '',
    from: process.env.CRM_MAIL_FROM || 'Книжный клуб Анны Бусел <club@annabusel.org>',
    replyTo: process.env.CRM_MAIL_REPLY_TO || '',
    // Unisender Go (24.12.2026): своя строка отписки в каждом письме, по
    // умолчанию по-английски. global_language=ru — по-русски. Когда поддержка
    // Unisender разрешит skip_unsubscribe, CRM_MAIL_SKIP_PROVIDER_UNSUB=1:
    // их строку убираем, остаётся наша отписка (F3) в рекламных письмах.
    skipProviderUnsubscribe: process.env.CRM_MAIL_SKIP_PROVIDER_UNSUB === '1',
  },
};

// В production секрет, не заданный или равный dev-дефолту, недопустим —
// падаем на старте, а не подписываем токены/URL dev-ключом. Задан, но короче
// 32 символов — только предупреждение (не роняем прод на pm2 restart).
// console.warn, а не logger: config/logger.js сам импортирует этот файл.
// В dev дефолты остаются.
if (process.env.NODE_ENV === 'production') {
  const required = {
    JWT_SECRET: [process.env.JWT_SECRET, 'dev-jwt-secret'],
    JWT_REFRESH_SECRET: [process.env.JWT_REFRESH_SECRET, 'dev-refresh-secret'],
    AUDIO_SECRET: [
      process.env.AUDIO_SECRET,
      'dev-audio-secret-CHANGE-IN-PROD-min-32-chars',
    ],
  };
  for (const [name, [value, devDefault]] of Object.entries(required)) {
    if (!value || value === devDefault) {
      throw new Error(
        `${name} не задан (или равен dev-дефолту) — в production обязателен`
      );
    }
    if (value.length < 32) {
      console.warn(
        `[config] ${name} короче 32 символов — рекомендуется усилить (min 32)`
      );
    }
  }
}

module.exports = config;
