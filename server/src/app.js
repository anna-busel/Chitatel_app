const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { errorHandler } = require('./middleware/error');
const { logClientErrors } = require('./middleware/request-log');
const {
  authLimiter,
  refreshLimiter,
  apiLimiter,
  uploadLimiter,
  reportLimiter,
  forgotPasswordLimiter,
  passwordLimiter,
} = require('./middleware/rate-limit');
const { success } = require('./utils/response');
const authRoutes = require('./routes/auth');
const passwordRoutes = require('./routes/password');
const bookRoutes = require('./routes/books');
const packageRoutes = require('./routes/packages');
const homeRoutes = require('./routes/home');
const audioRoutes = require('./routes/audio');
const imageRoutes = require('./routes/images');
const voiceRoutes = require('./routes/voice');
const progressRoutes = require('./routes/progress');
const clubRoutes = require('./routes/club');
const purchaseRoutes = require('./routes/purchases');
const webhookRoutes = require('./routes/webhooks');
const adminRoutes = require('./routes/admin');
const quoteRoutes = require('./routes/quotes');
const aiRoutes = require('./routes/ai');
const reportRoutes = require('./routes/reports');
const contentReportRoutes = require('./routes/content-reports');
const profileRoutes = require('./routes/profile');
const purchaseEmailRoutes = require('./routes/purchase-email');
const friendsRoutes = require('./routes/friends');
const followsRoutes = require('./routes/follows');
const userRoutes = require('./routes/users');
const shelfRoutes = require('./routes/shelf');
const streakRoutes = require('./routes/streak');
const feedRoutes = require('./routes/feed');
const notificationRoutes = require('./routes/notifications');
const adminPushRoutes = require('./routes/admin-push');
const adminUsersRoutes = require('./routes/admin-users');
const adminCatalogRoutes = require('./routes/admin-catalog');
const adminClubRoutes = require('./routes/admin-club');
const adminThoughtsRoutes = require('./routes/admin-thoughts');
const adminNotificationsRoutes = require('./routes/admin-notifications');
const adminReminderTextsRoutes = require('./routes/admin-reminder-texts');
const adminAnalyticsRoutes = require('./routes/admin-analytics');
const adminPaymentsRoutes = require('./routes/admin-payments');
const adminHomeBannersRoutes = require('./routes/admin-home-banners');
const crmRouter = require('./crm/routes');
const payRouter = require('./crm/routes/pay');
const meRouter = require('./crm/routes/me');

const app = express();

// Доверяем ОДНОМУ обратному прокси (nginx перед приложением). Без этого
// express-rate-limit видит заголовок X-Forwarded-For и падает с ошибкой
// ERR_ERL_UNEXPECTED_X_FORWARDED_FOR — из-за чего запросы на /api/auth
// (вход, refresh-токена) отбивались 500. Это ломало обновление токена при
// перезаходе: refresh падал → токен не обновлялся → экран клуба висел на
// «вечной загрузке». trust proxy=1 — корректное определение реального IP
// клиента из X-Forwarded-For, выставленного nginx.
app.set('trust proxy', 1);

// Security
app.use(helmet());

// CORS. crm.chitatel.app — интерфейс CRM (CRM-PLAN A4/A5): в продакшене он
// ходит в /api своего же домена через nginx, origin нужен для запросов
// напрямую на api.chitatel.app (VITE_API_URL).
app.use(cors({
  origin: process.env.NODE_ENV === 'production'
    ? ['https://chitatel.app', 'https://admin.chitatel.app', 'https://crm.chitatel.app']
    : '*',
  credentials: true,
}));

// Body parsing
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Health check
app.get('/api/health', (_req, res) => {
  return success(res, { status: 'ok' });
});

// Лог отказов 4xx по API: путь, код ошибки, id пользователя (UPDATES-PLAN B3).
app.use('/api', logClientErrors);

// Webhooks Apple — монтируем ДО общего apiLimiter, чтобы их не резать.
app.use('/api/webhooks', webhookRoutes);

// Общий лимит ~300/мин/IP на весь /api (webhooks выше + skip внутри).
app.use('/api', apiLimiter);

// Строгие лимиты (S3/M14). Вешаем ДО app.use('/api/auth', ...) и остальных
// роутов: express-rate-limit при непревышении зовёт next() и запрос идёт дальше.
// Auth: 10/мин только на вход/регистрацию (MASTER 12.2), refresh — 60/мин.
app.post('/api/auth/login', authLimiter);
app.post('/api/auth/register', authLimiter);
app.post('/api/auth/apple', authLimiter);
app.post('/api/auth/google', authLimiter);
app.post('/api/auth/refresh', refreshLimiter);
// Восстановление и смена пароля (UPDATES-PLAN P1/P2, 05.11.2026).
app.post('/api/auth/forgot-password', forgotPasswordLimiter);
app.post('/api/auth/reset-password', passwordLimiter);
app.post('/api/auth/change-password', passwordLimiter);
// Почта оплаты (27.11.2026): код на почту и его ввод — те же лимиты, что у пароля.
app.post('/api/profile/purchase-email/request', forgotPasswordLimiter);
app.post('/api/profile/purchase-email/confirm', passwordLimiter);
// Загрузки: картинка/голосовое в чат клуба, аватар — 20/мин.
app.post('/api/club/:clubMonthId/chat/image', uploadLimiter);
app.post('/api/club/:clubMonthId/chat/voice', uploadLimiter);
app.post('/api/profile/avatar', uploadLimiter);
// Своя книга с фото на полку (UPDATES-PLAN G2) — тот же лимит загрузок.
app.post('/api/shelf', uploadLimiter);
// Лента (H) и фото дня серии (I7) — тот же лимит загрузок.
app.post('/api/feed', uploadLimiter);
app.post('/api/streak/photo', uploadLimiter);
// Жалобы: на сообщение чата и на пользователя — 10/мин.
app.post('/api/club/chat/:messageId/report', reportLimiter);
app.post('/api/users/:id/report', reportLimiter);
app.post('/api/reports', reportLimiter);

// API Routes
app.use('/api/auth', authRoutes);
// forgot/reset/change-password — отдельный файл, тот же префикс (P1/P2).
app.use('/api/auth', passwordRoutes);
app.use('/api/books', bookRoutes);
app.use('/api/packages', packageRoutes);
app.use('/api/home', homeRoutes);
app.use('/api/progress', progressRoutes);
app.use('/api/club', clubRoutes);
app.use('/api/purchases', purchaseRoutes);
app.use('/api/admin', adminRoutes);

// Дневник (Фаза 5): цитаты, еженедельные ИИ-отчёты, согласие на ИИ.
app.use('/api/quotes', quoteRoutes);
// Жалоба на ИИ-разбор (F1 ANDROID-PLAN, требование Google R7).
app.use('/api/ai', aiRoutes);
app.use('/api/reports', reportRoutes);
// Жалоба на отзыв/профиль: POST /api/reports (UPDATES-PLAN A1).
app.use('/api/reports', contentReportRoutes);
// Раньше profileRoutes: у того router.use(requireAuth) на весь префикс.
app.use('/api/profile/purchase-email', purchaseEmailRoutes);
app.use('/api/profile', profileRoutes);
// Друзья (UPDATES-PLAN F2, 27.11.2026).
app.use('/api/friends', friendsRoutes);
app.use('/api/follows', followsRoutes);

// Пользователи (Фаза 6, A1): блокировка участника участником, список
// заблокированных, жалоба на пользователя. Apple Guideline 1.2 (UGC).
app.use('/api/users', userRoutes);

// Полка (UPDATES-PLAN G2) и серия (I3), 10.12.2026.
app.use('/api/shelf', shelfRoutes);
app.use('/api/streak', streakRoutes);
// Лента фото на Главной (UPDATES-PLAN H, 18.12.2026).
app.use('/api/feed', feedRoutes);

// Push-уведомления (Фаза 6, 6.1): регистрация APNs-токена устройства.
app.use('/api/notifications', notificationRoutes);

// Ручная отправка push из админки (MASTER 9): POST /api/admin/push/send.
// Отдельный роут-файл, чтобы не раздувать admin.js; та же защита requireAdmin.
app.use('/api/admin/push', adminPushRoutes);

// Управление участницами из админки (6.6): поиск, ручная выдача подписки и
// доступа к разборам/пакетам, роли, бан. Отдельный роут-файл; requireAdmin
// внутри. adminRoutes (/api/admin) не имеет /users-путей, поэтому запрос
// доходит сюда.
app.use('/api/admin/users', adminUsersRoutes);

// Каталог разборов из админки (6.6): CRUD книг, загрузка обложки и аудио-
// частей (ffprobe считает длительность), публикация. Отдельный роут-файл;
// requireAdmin внутри. Как и /users, не пересекается с путями adminRoutes.
app.use('/api/admin/catalog', adminCatalogRoutes);

// Клуб месяца из админки (6.6): CRUD клубов, привязка книги, даты, расписание
// открытия частей. Отдельный роут-файл; requireAdmin внутри.
app.use('/api/admin/club', adminClubRoutes);

// Мысль дня из админки (6.6): список фраз в БД (DailyThought), CRUD, показ
// текущей. Ротация та же (thought.service). Отдельный роут-файл; requireAdmin.
app.use('/api/admin/thoughts', adminThoughtsRoutes);

// Баннеры на главной (UPDATES-PLAN T, 05.11.2026): CRUD + загрузка картинки.
// Публичная отдача — GET /api/home/banners (routes/home.js).
app.use('/api/admin/home-banners', adminHomeBannersRoutes);

// Уведомления из админки (6.6): настройка напоминания «Запишите цитату»
// (текст, время, дни, вкл/выкл). Отдельный роут-файл; requireAdmin внутри.
app.use('/api/admin/notifications', adminNotificationsRoutes);

// Тексты напоминания «Запишите цитату» (03.10.2026): список формулировок в БД
// (ReminderText), CRUD, показ следующей в очереди. Ротация по курсору —
// services/reminder-text.service. Отдельный роут-файл; requireAdmin внутри.
app.use('/api/admin/reminder-texts', adminReminderTextsRoutes);

// Аналитика для дашборда (6.6): выручка, покупки по дням, подписчики, топ
// разборов, активность. Отдельный роут-файл; requireAdmin внутри.
app.use('/api/admin/analytics', adminAnalyticsRoutes);

// Список оплат (6.6): построчно все платежи — Apple + выданные вручную,
// кто/что/сколько/когда, с фильтром по платформе. Отдельный роут-файл;
// requireAdmin внутри.
app.use('/api/admin/payments', adminPaymentsRoutes);

// CRM команды (CRM-PLAN A1): свой вход и JWT со scope:'crm', см. crm/routes.
app.use('/api/crm', crmRouter);

// Страницы оплаты (CRM-PLAN E3): публичные API без входа, на POST — 10/мин.
app.post('/api/pay/quote', reportLimiter);
app.post('/api/pay/checkout', reportLimiter);
app.post('/api/pay/o/:num', reportLimiter);
// E5: код из письма для оплаты с баланса — тот же лимит.
app.post('/api/pay/balance/code', reportLimiter);
app.post('/api/pay/balance/verify', reportLimiter);
// Личный кабинет на сайте (E5a): до /api/pay, иначе GET /api/pay/me ушёл бы в /:slug.
app.post('/api/pay/me/link', reportLimiter);
app.post('/api/pay/me/login', reportLimiter);
app.post('/api/pay/me/orders/:num/resend', reportLimiter);
app.use('/api/pay/me', meRouter);
app.use('/api/pay', payRouter);

/* ------------------------------------------------------------------ *
 *              СТАТИКА: АДМИНКА И ЮРИДИЧЕСКИЕ СТРАНИЦЫ               *
 * ------------------------------------------------------------------ */

// ⚠️ ВАЖНО: helmet() выше выставляет строгий Content-Security-Policy, в котором
// инлайновые <script> и <style> ЗАПРЕЩЕНЫ. Для API это правильно, но наши
// статические страницы (админка, privacy/terms) — одностраничные, со стилями и
// скриптом внутри файла. Без послабления браузер молча не выполнит скрипт, и
// админка откроется ПУСТОЙ. Поэтому на этих двух путях (и только на них)
// переопределяем CSP: разрешаем инлайн, всё остальное оставляем закрытым.
const staticPageCsp = helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      // helmet по умолчанию ставит script-src-attr 'none' — это ОТДЕЛЬНАЯ от
      // scriptSrc директива, которая блокирует именно инлайновые обработчики
      // событий (onclick="..."). Вся админка и legal-страницы построены на
      // onclick, поэтому без этого послабления кнопки молча не срабатывают
      // (в консоли: «Executing inline event handler violates ... script-src-attr
      // 'none'»). Разрешаем инлайн-обработчики только на этих статических путях.
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      connectSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
    },
  },
});

// Админка модерации (Фаза 6, A5) — https://api.chitatel.app/admin
//
// Apple Guideline 1.2 требует реакции на жалобы в течение 24 часов. Серверные
// эндпоинты (/api/admin/*) были готовы с задачи 4.4, но UI не существовало
// нигде — разобрать жалобу или ответить на вопрос Q&A можно было только
// curl'ом. Страница без сборки (никакого React/Vite): ходит в те же эндпоинты
// под токеном Анны (role=admin).
//
// РЕШЕНИЕ 12.07.2026: это НЕ времянка. Полноценная панель (задача 6.6) будет
// наращиваться ИЗ ЭТОЙ ЖЕ страницы — добавятся разделы «Книги», «Клуб месяца»,
// «Аудио», «Push». Отдельную React-панель не делаем: для одного пользователя
// сборочный стек не окупается, а переписывать работающее заново — потеря.
// Поддомен admin.chitatel.app поднимем, когда панель дорастёт (одна строка
// в nginx, изменений в коде не потребует).
app.use('/admin', staticPageCsp, express.static(path.join(__dirname, '..', 'admin')));

// Ссылки на сообщения чата клуба и файлы проверки домена для Universal
// Links / App Links (CH2, 18.12.2026): /m/<id>, /.well-known/*.
app.use(require('./routes/app-links'));

// Юридические страницы (Фаза 6, A3) — Privacy Policy, Terms/EULA, Support.
// Ссылки указываются в App Store Connect и открываются из приложения (paywall,
// экран поддержки): https://api.chitatel.app/legal/privacy и т.д.
// extensions:['html'] — чтобы /legal/privacy отдавал privacy.html без .html.
app.use(
  '/legal',
  staticPageCsp,
  express.static(path.join(__dirname, '..', 'public', 'legal'), {
    extensions: ['html'],
  })
);

// Страницы оплаты pay.chitatel.app (CRM-PLAN E3): nginx отдаёт домен целиком
// сюда. HTML + pay.js + pay.css без инлайна, поэтому CSP строгий; встраивать
// страницу можно только в CRM (превью на вкладке «Страницы оплаты»).
const PAY_HOST = 'pay.chitatel.app';
const payDir = path.join(__dirname, 'crm', 'pay');
const payCsp = helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      connectSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      formAction: ["'self'"],
      frameAncestors: ["'self'", 'https://crm.chitatel.app'],
    },
  },
  frameguard: false,
});
app.use('/_pay', payCsp, express.static(payDir, { index: false, maxAge: '10m' }));
// Личный кабинет pay.chitatel.app/me (E5a) — своя страница, до общего правила продуктов.
app.get(/^\/me\/?$/, (req, res, next) => {
  if (req.hostname !== PAY_HOST && process.env.NODE_ENV === 'production') {return next();}
  return payCsp(req, res, () => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    res.sendFile(path.join(payDir, 'me.html'));
  });
});
app.get(/^\/(?:o\/\d+|[a-z0-9-]{1,80})\/?$/, (req, res, next) => {
  if (req.hostname !== PAY_HOST && process.env.NODE_ENV === 'production') {return next();}
  return payCsp(req, res, () => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(payDir, 'index.html'));
  });
});
// Отписка от рассылок (CRM-PLAN F3): ссылка в письме и One-Click (RFC 8058).
const crmMail = require('./crm/services/crm-mail.service');
const unsubPage = (ok) => `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Отписка</title><link rel="stylesheet" href="/_pay/pay.css"></head><body><main class="wrap"><div class="brand">ЧИТАТЕЛЬ · КНИЖНЫЙ КЛУБ АННЫ БУСЕЛ</div><div class="card"><h1>${ok ? 'Вы отписались от рассылок' : 'Ссылка не сработала'}</h1><p>${ok ? 'Больше не будем присылать новости и акции. Письма об оплатах и доступе будут приходить, как и раньше.' : 'Напишите менеджеру, и мы отпишем вас вручную: <a href="https://t.me/manager_bookclub">t.me/manager_bookclub</a>.'}</p></div></main></body></html>`;
app.get('/unsubscribe/:token', payCsp, async (req, res, next) => {
  try {
    const r = await crmMail.unsubscribe(req.params.token);
    res.set('Cache-Control', 'no-store');
    return res.status(r.ok ? 200 : 404).type('html').send(unsubPage(r.ok));
  } catch (err) {
    return next(err);
  }
});
app.post('/unsubscribe/:token', async (req, res, next) => {
  try {
    const r = await crmMail.unsubscribe(req.params.token);
    return res.status(r.ok ? 200 : 404).end();
  } catch (err) {
    return next(err);
  }
});

app.get('/', (req, res, next) => {
  if (req.hostname !== PAY_HOST) {return next();}
  return res.redirect(302, 'https://annabusel.org/books');
});

// Audio streaming (на корне, не под /api — это стриминг файлов, не JSON API)
// Защита через signed URL — проверяется внутри роута.
app.use('/audio', audioRoutes);

// Картинки чата клуба (4.6) — тоже на корне, защита через signed URL.
app.use('/images', imageRoutes);

// Голосовые сообщения чата клуба (4.12) — на корне, защита через signed URL.
app.use('/voice', voiceRoutes);

// 404 handler
app.use((_req, res) => {
  return res.status(404).json({
    success: false,
    error: {
      code: 'NOT_FOUND',
      message: 'Маршрут не найден',
      details: {},
    },
  });
});

// Global error handler (должен быть последним)
app.use(errorHandler);

module.exports = app;
