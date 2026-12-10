const mongoose = require('mongoose');

// Устройство пользователя для push (задача C1 ANDROID-PLAN, 09.09.2026).
// token — APNs-токен для ios, FCM-токен для android.
// Один токен принадлежит ровно одному пользователю: при регистрации он
// снимается у всех остальных (routes/notifications.js).
const deviceSchema = new mongoose.Schema(
  {
    token: { type: String, required: true },
    platform: { type: String, enum: ['ios', 'android'], required: true },
    updatedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    email: { type: String, unique: true, sparse: true },
    name: String,

    // Ссылка на аватар (signed URL с фиксированным exp — стабильна, кэшируется).
    // Она же попадает в снапшот автора каждого сообщения чата, поэтому фото
    // видно напротив реплик участницы.
    avatarUrl: String,
    // Относительный путь файла на диске (для перевыпуска ссылки и удаления
    // старого файла при смене фото). Появился в Фазе 6 (задача 6.2).
    avatarStoragePath: String,

    authProvider: { type: String, enum: ['apple', 'google', 'email'] },
    appleUserId: { type: String, unique: true, sparse: true },

    // Refresh-токен Apple, полученный обменом authorizationCode при входе
    // (Фаза 6, A2). Нужен РОВНО для одного: отозвать доступ приложения при
    // удалении аккаунта (Apple требует revoke у приложений с Sign in with
    // Apple). Больше нигде не используется. Клиенту не отдаётся никогда.
    // ⚠️ У пользователей, вошедших ДО этой правки, поля нет — отзывать нечего,
    // удаление аккаунта просто пройдёт без revoke (в логах будет предупреждение).
    appleRefreshToken: String,

    googleUserId: { type: String, unique: true, sparse: true },
    passwordHash: String,

    // Код восстановления пароля (UPDATES-PLAN P1, 05.11.2026), только для
    // authProvider 'email'. codeHash — HMAC-SHA256 от кода, сам код не
    // хранится; срок 15 мин, attempts — неверные вводы (максимум 5), sentAt —
    // для паузы 60 с между письмами. select:false — поле не попадает ни в
    // один ответ, читается только явно (routes/password.js).
    passwordReset: {
      type: {
        codeHash: String,
        expiresAt: Date,
        attempts: { type: Number, default: 0 },
        sentAt: Date,
      },
      select: false,
      default: undefined,
    },

    // Почты, с которыми участница оплачивала (27.11.2026, решение Гиорги):
    // подтверждены кодом из письма. По ним CRM находит её оплаты, если почта
    // аккаунта другая (вход через Apple со скрытой почтой и т.п.).
    purchaseEmails: { type: [String], default: [] },
    // Код подтверждения почты оплаты: как passwordReset, плюс сама почта.
    purchaseEmailCode: {
      type: {
        email: String,
        codeHash: String,
        expiresAt: Date,
        attempts: { type: Number, default: 0 },
        sentAt: Date,
      },
      select: false,
      default: undefined,
    },

    subscriptionStatus: {
      type: String,
      enum: ['free', 'basic', 'premium', 'expired'],
      default: 'free',
    },
    // Период подписки. 'season' — сезонный тариф 3 мес (club.basic.season,
    // модель подписок 15.06.2026). Добавлен фиксом B4 аудита 07.07.2026:
    // раньше enum его не знал, и purchase.service писал null.
    subscriptionPlan: {
      type: String,
      enum: ['monthly', 'season', 'semiannual', 'annual', null],
      default: null,
    },
    subscriptionExpiresAt: Date,
    // Идентификатор действующей подписки во внешней системе: у Apple это
    // originalTransactionId, у Google — purchaseToken. И тот и другой не
    // меняются при продлении. Имя историческое, переименовывать не стали
    // (поле нигде не читается, нужно только для поддержки) — платформу
    // говорит соседнее поле.
    subscriptionOriginalTransactionId: String,
    // 'apple' | 'google' (задача E4 ANDROID-PLAN, 09.09.2026). У подписок,
    // оформленных до этой даты, поля нет — они все Apple.
    subscriptionPlatform: {
      type: String,
      enum: ['apple', 'google', null],
      default: null,
    },
    gracePeriodExpiresAt: Date,

    // Клубные месяцы, ОПЛАЧЕННЫЕ подпиской (ключи 'YYYY-M', month 1..12).
    // Пополняется в purchase.service.applyTransaction при каждой успешной
    // транзакции подписки; при возврате денег (refunded) оплаченные той
    // транзакцией месяцы снимаются. Доступ к клубу и к книге клуба сверяется
    // РОВНО с этим набором (а не вычисляется из subscriptionExpiresAt) — см.
    // resolveClubAccess и userHasBookAccess. Появилось 30.07.2026 при переходе
    // на хранимый оплаченный набор. Существующим подписчикам засевается
    // одноразовым scripts/backfill-club-entitlements.js.
    clubMonthsEntitled: { type: [String], default: [] },

    // Месяцы Тарифа 2 «Клуб + встречи с Анной» (UPDATES-PLAN M, 28.10.2026),
    // те же ключи 'YYYY-M'. Тариф 2 = клуб месяца + живые встречи в Zoom, поэтому
    // ключ здесь всегда идёт вместе с ключом в clubMonthsEntitled.
    // Пополняется: покупкой club.premium.* (applyTransaction), ручной выдачей в
    // админке (status=premium или «Тариф 2 на месяц»), позже — CRM.
    // Ссылку на встречу клуба сервер отдаёт только тем, у кого месяц клуба
    // есть в этом наборе (см. hasTier2ForClub в middleware/subscription.js).
    tier2MonthsEntitled: { type: [String], default: [] },

    // «Чат остаётся» (CRM-PLAN B4, 05.11.2026): ключи 'YYYY-M' клубов, чат
    // которых остаётся открытым и после архивного окна (продукт CRM с
    // chatForever). Работает только вместе с ключом в clubMonthsEntitled —
    // см. computeClubAccess. Пишет только entitlement.service (CRM).
    clubChatForever: { type: [String], default: [] },

    hasArchiveAccess: { type: Boolean, default: false },
    purchasedBooks: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Book' }],
    purchasedPackages: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Package' }],

    aiConsent: { type: Boolean, default: false },

    // ⚠️ УСТАРЕВШЕЕ поле (до 09.09.2026): один APNs-токен на пользователя.
    // Заменено на devices[] ради Android — у человека может быть и iPhone, и
    // андроид, а одно поле хранит только последний токен.
    // НЕ удалено намеренно: push.service читает его как ЗАПАСНОЙ источник
    // iOS-токена, а routes/notifications.js продолжает его писать при
    // регистрации с ios. Поэтому пуши на iPhone работают и до прогона
    // миграции, и если код придётся откатить назад. Снимать поле — отдельной
    // чисткой, когда devices приживётся.
    pushToken: String,

    // Устройства для push (задача C1 ANDROID-PLAN). Заполняется при
    // POST /api/notifications/register; существующим пользователям
    // засевается одноразовым scripts/migrate-push-devices.js.
    devices: { type: [deviceSchema], default: [] },

    // Настройки push (экран 4.31). reports — недельный + месячный отчёты (одна
    // настройка, решение проекта 24.07.2026, заменила weeklyReport). news —
    // новости/анонсы сезона. aiReady — «разбор цитаты готов».
    pushSettings: {
      dailyQuote: { type: Boolean, default: true },
      newAudio: { type: Boolean, default: true },
      aiReady: { type: Boolean, default: true },
      chatMessages: { type: Boolean, default: true },
      reports: { type: Boolean, default: true },
      news: { type: Boolean, default: true },
      reminders: { type: Boolean, default: true },
      // Пуши чата клуба (07.11.2026): «Анна написала в чате» и вечерняя
      // сводка. Работают только вместе с chatMessages — старые версии
      // приложения знают лишь его, выключив его, участница глушит всё про чат.
      clubAnna: { type: Boolean, default: true },
      // «Все сообщения в чате» (решение Анны 15.11.2026): пуш о каждом
      // сообщении в чате клуба. Тоже только вместе с chatMessages; у старых
      // аккаунтов поля нет → считаем включённым.
      clubAll: { type: Boolean, default: true },
      clubDigest: { type: Boolean, default: true },
      // «Предложения и акции» (UPDATES-PLAN K0, 15.11.2026): пуши о покупке
      // (с target). Apple 4.5.4 — рекламные пуши только с явного согласия,
      // поэтому по умолчанию ВЫКЛ и проверяется строго === true (у старых
      // аккаунтов поля нет → не шлём).
      offers: { type: Boolean, default: false },
      // Заявки в друзья и «приняла заявку» (UPDATES-PLAN F3, 27.11.2026).
      friends: { type: Boolean, default: true },
      // Вечерний пуш серии (UPDATES-PLAN I5, 10.12.2026). Нет поля → включено.
      streak: { type: Boolean, default: true },
    },

    // Серия (UPDATES-PLAN I1, 10.12.2026), считает services/streak.service.js.
    // streakCurrent — засчитанных дней подряд (дни, закрытые заморозкой, не
    // прибавляют, но и не рвут); streakBest — рекорд; streakFreezes — 0..2;
    // streakLastDate — последний закрытый день 'YYYY-MM-DD' (засчитан или
    // заморожен) по поясу участницы; streakPushDate — день последнего
    // вечернего пуша серии (защита от повтора).
    streakCurrent: { type: Number, default: 0 },
    streakBest: { type: Number, default: 0 },
    streakFreezes: { type: Number, default: 0 },
    streakLastDate: { type: String, default: null },
    streakPushDate: { type: String, default: null },
    // Часовой пояс IANA ('Europe/Moscow'), присылает приложение при входе и
    // старте (PATCH /api/profile {timezone}). Нет → Europe/Moscow.
    timezone: { type: String, default: null },
    surveyAnswers: mongoose.Schema.Types.Mixed,
    // Флаг прохождения персонализации (онбординг-опрос, задача 6.3). Ставится
    // true при завершении опроса ИЛИ при «Пропустить» — чтобы больше не
    // переспрашивать (вариант А). Гейтит показ опроса на сервере, поэтому
    // переживает переустановку и вход на втором устройстве.
    onboardingCompleted: { type: Boolean, default: false },
    referralCode: { type: String, unique: true, sparse: true },
    referredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    country: String,
    city: String,
    // Почта для рассылки/новостей вне приложения (экран онбординга «Страна/
    // город/рассылка»). Отдельно от email аккаунта: при Apple «Скрыть email»
    // аккаунтная почта техническая, поэтому реальную для рассылки спрашиваем
    // явно и с отдельным согласием (marketingConsent) — под это нужна строка в
    // Политике конфиденциальности.
    marketingEmail: String,
    marketingConsent: { type: Boolean, default: false },

    refreshTokens: [String],

    role: { type: String, enum: ['user', 'admin'], default: 'user' },
    // Служебный админ (23.11.2026): вход в админку для команды. В клубе не
    // виден — нет в участницах, упоминаниях и пушах чата. Создаётся
    // scripts/staff-admin.js, у участниц не ставится.
    staffOnly: { type: Boolean, default: false },

    // Модерация (задача 4.4). Apple Guideline 1.2 — UGC moderation tools.
    // isBanned — полный бан, юзер не может ни писать, ни заходить в клуб.
    // mutedUntil — временный мьют (Date в будущем); после этой даты автоматически снимается.
    isBanned: { type: Boolean, default: false },
    mutedUntil: { type: Date, default: null },

    // Блокировка участников самим пользователем (Фаза 6, A1).
    // Apple Guideline 1.2 требует, чтобы в приложении с UGC участник мог
    // заблокировать другого участника — тогда его сообщения не показываются.
    // Фильтрация на сервере: GET /api/club/chat, /chat/context, pinnedMessage
    // и reply-снапшоты; на клиенте — входящие сообщения по WebSocket.
    // Заблокировать администратора (автора клуба) нельзя — см. routes/users.js.
    blockedUsers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    // Описание профиля (UPDATES-PLAN F1, 27.11.2026), до 300 символов.
    bio: { type: String, default: '', maxlength: 300 },
    // 05.12.2026: город в публичном профиле — только если включила сама
    // (город из онбординга вводили, не зная, что его увидят другие).
    showCity: { type: Boolean, default: false },

    // Когда участница приняла правила сообщества (UPDATES-PLAN A3, Google UGC
    // policy, 05.11.2026). Без отметки публиковать нельзя: отзыв на разбор
    // отвечает 403 UGC_RULES_REQUIRED. Ставится POST /api/profile/ugc-rules.
    ugcRulesAcceptedAt: { type: Date, default: null },

    isDeleted: { type: Boolean, default: false },
    deletionRequestedAt: Date,
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model('User', userSchema);
