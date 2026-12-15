const mongoose = require('mongoose');
const { AppError } = require('./error');
const User = require('../models/User');
const ClubMonth = require('../models/ClubMonth');

/**
 * Конец АРХИВНОГО ОКНА клуба = последняя миллисекунда СЛЕДУЮЩЕГО
 * календарного месяца после месяца, в котором клуб закончился (endsAt).
 *
 * МОДЕЛЬ ДОСТУПА (согласована 08.07.2026, календарная): клуб доступен на
 * ЧТЕНИЕ И ЗАПИСЬ весь свой месяц + весь следующий календарный месяц (архив).
 * Пример: июльский клуб → активен в июле, архив весь август (до 31 авг 23:59).
 * Привязка к КАЛЕНДАРЮ (а не «+31 день») убирает расхождение с датами Apple:
 * дата платежа больше не влияет на то, какой клуб виден — только календарь.
 *
 * Возвращает Date = последний момент следующего месяца ПО МОСКВЕ.
 * Для клуба октября → 30 ноября 23:59:59.999 МСК (= 20:59:59.999 UTC).
 *
 * ⛔️ 05.11.2026: месяц клуба берём по UTC, конец окна ставим по Москве —
 * независимо от часового пояса сервера. Раньше считалось в местном времени
 * сервера, а админка (`admin-club.js` monthBounds) пишет endsAt как
 * «последний день 23:59:59.999 UTC». На сервере в поясе МСК это уже 1-е
 * число следующего месяца, и окно уезжало на месяц дальше: клуб октября
 * был открыт архивом до 31.12 вместо 30.11, сентября — до 30.11 вместо
 * 31.10 (скрин Анны 05.11). Клубы, заведённые старым скриптом в местном
 * времени (endsAt 23:59 МСК = 20:59 UTC), по UTC в том же месяце — для них
 * результат не меняется. Тесты: tests/archive-window.test.js.
 */
const MSK_OFFSET_HOURS = 3;
function archiveWindowEnd(endsAt) {
  const d = new Date(endsAt);
  // День 0 месяца (m+2) = последний день месяца (m+1), то есть следующего.
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 2, 0, 23 - MSK_OFFSET_HOURS, 59, 59, 999)
  );
}

/**
 * Длительность оплаченного периода подписки в КЛУБНЫХ МЕСЯЦАХ по плану.
 * monthly=1, season=3, semiannual=6, annual=12. Неизвестный/пустой план →
 * трактуем как месячный (минимальный доступ — 1 клуб), чтобы никогда не
 * открыть лишнего.
 */
function planDurationMonths(plan) {
  switch (plan) {
    case 'season':
      return 3;
    case 'semiannual':
      return 6;
    case 'annual':
      return 12;
    case 'monthly':
    default:
      return 1;
  }
}

/**
 * Клубные месяцы, которые ОПЛАЧИВАЕТ одна транзакция подписки, по дате покупки
 * и плану. Якорь = КАЛЕНДАРНЫЙ месяц purchaseDate (Apple при продлении ставит
 * purchaseDate = дата списания за это продление), далее подряд `duration`
 * месяцев. Пример: monthly, purchaseDate 5 сентября → ['2026-9']. Season,
 * purchaseDate 10 сентября → ['2026-9','2026-10','2026-11'].
 *
 * Вызывается в purchase.service.applyTransaction при КАЖДОЙ успешной
 * транзакции подписки; результат накапливается в user.clubMonthsEntitled —
 * это и есть «оплаченный набор», по которому проверяется доступ. Так дата
 * фиксируется один раз в момент платежа и не пересчитывается из expiresAt.
 *
 * Возвращает МАССИВ ключей вида 'YYYY-M' (month 1..12).
 */
function clubMonthKeysForPurchase(purchaseDate, plan) {
  const keys = [];
  if (!purchaseDate) return keys;
  const d = new Date(purchaseDate);
  const duration = planDurationMonths(plan);
  const startAbs = d.getFullYear() * 12 + d.getMonth();
  for (let i = 0; i < duration; i += 1) {
    const abs = startAbs + i;
    const year = Math.floor(abs / 12);
    const month = (abs % 12) + 1; // 0-11 → 1-12
    keys.push(`${year}-${month}`);
  }
  return keys;
}

/**
 * Оплаченный набор клубных месяцев, ВЫЧИСЛЕННЫЙ из expiresAt + плана.
 * Используется ТОЛЬКО одноразовым бэкфиллом (scripts/backfill-club-
 * entitlements.js), чтобы засеять clubMonthsEntitled существующим подписчикам,
 * оформившимся ДО перехода на хранимый набор. В рантайме доступа НЕ участвует.
 *
 * Период = [expiresAt − длительность_плана; expiresAt]. Первый оплаченный клуб
 * = месяц начала периода, далее подряд `duration` месяцев.
 * Возвращает МАССИВ ключей 'YYYY-M' (month 1..12).
 */
function coveredClubMonthKeys(expiresAt, plan) {
  const keys = [];
  if (!expiresAt) return keys;
  const exp = new Date(expiresAt);
  const duration = planDurationMonths(plan);
  const expAbs = exp.getFullYear() * 12 + exp.getMonth();
  const startAbs = expAbs - duration;
  for (let i = 0; i < duration; i += 1) {
    const abs = startAbs + i;
    const year = Math.floor(abs / 12);
    const month = (abs % 12) + 1; // 0-11 → 1-12
    keys.push(`${year}-${month}`);
  }
  return keys;
}

/**
 * Ключ клубного месяца для сравнения с оплаченным набором.
 * ClubMonth хранит month (1..12) и year.
 */
function clubMonthKey(club) {
  return `${club.year}-${club.month}`;
}

/**
 * Фильтр Mongo «участницы клуба»: ключ месяца в clubMonthsEntitled (с
 * includeAdmins — или role=admin), без бана и удалённых. Общий для списка
 * участниц E1 (routes/club.js, GET /:clubMonthId/members) и пушей чата
 * (services/club-chat-push.service.js). Чистая функция.
 */
function clubMembersFilter(club, { includeAdmins = true } = {}) {
  const filter = {
    isBanned: { $ne: true },
    isDeleted: { $ne: true },
  };
  if (includeAdmins) {
    // Служебные админы команды (staffOnly) в клубе не показываются.
    filter.$or = [
      { clubMonthsEntitled: clubMonthKey(club) },
      { role: 'admin', staffOnly: { $ne: true } },
    ];
  } else {
    filter.clubMonthsEntitled = clubMonthKey(club);
  }
  return filter;
}

/**
 * Middleware проверки подписки на клуб.
 *
 * Стек проверок:
 * 1. requireAuth должен быть до этого middleware (req.user.userId есть)
 * 2. Загружаем User из БД
 * 3. Проверяем бан/мьют (модерация 4.4)
 * 4. Проверяем статус подписки + grace period
 *
 * Архивный доступ обрабатывается отдельно — см. resolveClubAccess.
 */
const requireSubscription = async (req, _res, next) => {
  try {
    if (!req.user || !req.user.userId) {
      return next(new AppError('UNAUTHORIZED', 'Требуется авторизация', 401));
    }

    const user = await User.findById(req.user.userId)
      .select(
        'subscriptionStatus subscriptionPlan subscriptionExpiresAt gracePeriodExpiresAt role isBanned mutedUntil'
      )
      .lean();

    if (!user) {
      return next(new AppError('UNAUTHORIZED', 'Пользователь не найден', 401));
    }

    if (user.isBanned) {
      return next(
        new AppError(
          'CLUB_BLOCKED',
          'Ваш аккаунт заблокирован за нарушение правил',
          403
        )
      );
    }

    // Админ имеет полный доступ ко всему.
    if (user.role === 'admin') {
      req.subscriber = {
        userId: req.user.userId,
        status: 'admin',
        tier: 'admin',
        expiresAt: null,
        isActive: true,
        isMuted: false,
      };
      return next();
    }

    const now = new Date();
    const isExpired =
      !user.subscriptionExpiresAt || user.subscriptionExpiresAt < now;

    const isInGrace =
      user.gracePeriodExpiresAt && user.gracePeriodExpiresAt > now;

    const isActive =
      (user.subscriptionStatus === 'basic' ||
        user.subscriptionStatus === 'premium') &&
      (!isExpired || isInGrace);

    if (!isActive) {
      return next(
        new AppError(
          'SUBSCRIPTION_REQUIRED',
          'Для доступа к клубу нужна подписка',
          403
        )
      );
    }

    const isMuted = user.mutedUntil && user.mutedUntil > now;

    req.subscriber = {
      userId: req.user.userId,
      status: user.subscriptionStatus,
      tier: user.subscriptionStatus,
      plan: user.subscriptionPlan || null,
      expiresAt: user.subscriptionExpiresAt,
      isActive: true,
      isMuted,
    };
    return next();
  } catch (err) {
    return next(err);
  }
};

/**
 * Middleware проверки админских прав (роль 'admin' в User).
 */
const requireAdmin = async (req, _res, next) => {
  try {
    if (!req.user || !req.user.userId) {
      return next(new AppError('UNAUTHORIZED', 'Требуется авторизация', 401));
    }

    const user = await User.findById(req.user.userId).select('role').lean();
    if (!user || user.role !== 'admin') {
      return next(new AppError('FORBIDDEN', 'Доступ только для администратора', 403));
    }

    req.isAdmin = true;
    return next();
  } catch (err) {
    return next(err);
  }
};

/**
 * ЯДРО проверки доступа к клубу — чистая функция без req/res (аудит P11).
 * Используется и HTTP middleware resolveClubAccess, и socket/index.js
 * (checkClubAccess), чтобы у сокета была РОВНО та же логика, что у HTTP
 * (раньше сокет пускал любого подписчика/архивника в любой клуб).
 *
 * user — lean User с полями subscriptionStatus, subscriptionPlan,
 *   subscriptionExpiresAt, gracePeriodExpiresAt, clubMonthsEntitled,
 *   clubChatForever (B4, 05.11.2026), role, mutedUntil. Бан (isBanned)
 *   здесь НЕ проверяется — это делает вызывающий.
 * club — lean ClubMonth (month, year, startsAt, endsAt).
 * now — Date (по умолчанию текущее время).
 *
 * Возвращает объект clubAccess ({ kind: 'admin'|'active'|'future'|'archive',
 * canPost, tier, plan, isMuted, mutedUntil }) или null, если доступа нет.
 * Правила — см. комментарий к resolveClubAccess ниже.
 */
function computeClubAccess(user, club, now = new Date()) {
  const isMuted = user.mutedUntil && user.mutedUntil > now;

  // Админ — полный доступ к любому клубу (текущий/архив/будущий/старый).
  if (user.role === 'admin') {
    return { kind: 'admin', canPost: true, isMuted: false };
  }

  const isInGrace =
    user.gracePeriodExpiresAt && user.gracePeriodExpiresAt > now;
  const hasActiveSub =
    (user.subscriptionStatus === 'basic' ||
      user.subscriptionStatus === 'premium') &&
    (user.subscriptionExpiresAt > now || isInGrace);

  const plan = user.subscriptionPlan || null;

  // Оплаченный набор клубных месяцев — ХРАНИМЫЙ (пополняется в
  // purchase.service при каждой транзакции подписки).
  const coveredKeys = new Set(user.clubMonthsEntitled || []);
  const isPaidClub = coveredKeys.has(clubMonthKey(club));

  // Классифицируем запрошенный клуб по времени (КАЛЕНДАРНО).
  const isCurrent = club.startsAt <= now && club.endsAt >= now;
  const isFuture = club.startsAt > now;
  // Архивное окно = до конца СЛЕДУЮЩЕГО календарного месяца после endsAt.
  const archiveEnd = archiveWindowEnd(club.endsAt);
  const isInArchiveWindow = club.endsAt < now && now <= archiveEnd;
  // isTooOld: club.endsAt < now && now > archiveEnd — старше архивного окна.

  // — Текущий клуб — доступ только если он в оплаченном наборе —
  if (isCurrent) {
    if (hasActiveSub && isPaidClub) {
      return {
        kind: 'active',
        tier: user.subscriptionStatus,
        plan,
        canPost: !isMuted,
        isMuted,
        mutedUntil: isMuted ? user.mutedUntil : null,
      };
    }
    // Нет подписки/не оплачен этот клуб → paywall.
    return null;
  }

  // — Будущий клуб (анонс) — только если оплачен вперёд (сезон), read-only —
  if (isFuture) {
    if (hasActiveSub && isPaidClub) {
      return {
        kind: 'future',
        tier: user.subscriptionStatus,
        plan,
        canPost: false,
        isMuted: false,
      };
    }
    return null;
  }

  // — Архивный клуб в календарном окне (следующий месяц) — МОЖНО ПИСАТЬ —
  // БОНУС-МЕСЯЦ: клуб, который человек ОПЛАТИЛ, остаётся полностью рабочим
  // весь следующий календарный месяц — чат, Q&A, разбор. Оплатил сентябрь →
  // в октябре сентябрьский клуб живой; продлил или нет, значения не имеет,
  // он за этот клуб заплатил.
  //
  // ⛔️ 17.08.2026 — проверка isPaidClub здесь ОБЯЗАТЕЛЬНА, не убирать.
  // Раньше тут стоял everSubscribed (любой, кто когда-либо платил), без
  // сверки с оплаченным набором. Из-за этого человек, впервые оплативший
  // сентябрь, забирал АВГУСТОВСКИЙ клуб даром — и чат, и разбор. Это тот же
  // класс бага, что чинили 30.07 для текущего клуба, только в другую сторону.
  // Клуб, которого нет в clubMonthsEntitled, не открывается никогда.
  // «Чат остаётся» (CRM-PLAN B4, 05.11.2026): месяцы из user.clubChatForever
  // (продукт CRM с chatForever) не закрываются и после архивного окна —
  // тот же режим archive, писать можно. Месяц обязан быть и в оплаченном
  // наборе: возврат снимает клубный месяц — с ним уходит и чат.
  const isChatForever =
    club.endsAt < now && (user.clubChatForever || []).includes(clubMonthKey(club));
  if ((isInArchiveWindow || isChatForever) && isPaidClub) {
    return {
      kind: 'archive',
      tier: user.subscriptionStatus,
      plan,
      canPost: !isMuted,
      isMuted,
      mutedUntil: isMuted ? user.mutedUntil : null,
    };
  }

  // — Старый клуб (вне архивного окна) или free без подписки → нет доступа —
  return null;
}

/**
 * Middleware определения уровня доступа к КОНКРЕТНОМУ клубу.
 *
 * МОДЕЛЬ ДОСТУПА (пересмотрена 30.07.2026 — ХРАНИМЫЙ ОПЛАЧЕННЫЙ НАБОР):
 * Подписка открывает клуб НЕ «какой сейчас по календарю», а РОВНО те клубные
 * месяцы, что лежат в user.clubMonthsEntitled. Этот набор пополняется в
 * purchase.service.applyTransaction при каждой успешной транзакции подписки
 * (из даты платежа + плана), поэтому доступ опирается на факт оплаты, а не на
 * пересчёт из expiresAt. Месячная = 1 клуб (месяц покупки), сезон = 3,
 * полугодие = 6, год = 12.
 *
 * Почему так (баг, который чинили): раньше любой активный подписчик получал
 * ТЕКУЩИЙ по календарю клуб. Из-за расхождения «клуб с 1 числа» vs «оплата
 * Apple с 5 числа» августовский плательщик 1–5 сентября хватал сентябрьский
 * клуб бесплатно. Теперь клуб доступен, только если его (месяц,год) в наборе.
 *
 * Архив (бонус-месяц) работает по ТОМУ ЖЕ набору: клуб из clubMonthsEntitled
 * остаётся полностью доступен (чат, Q&A, разбор, canPost=true) весь следующий
 * календарный месяц. Продление на это не влияет — оплатил клуб, значит месяц
 * хвоста твой. Клуб НЕ из набора не открывается ни как архив, ни как текущий.
 *
 * 12.07.2026: в clubAccess есть поле plan ('monthly'|'season'|...|null) —
 * клиент скрывает плашку «оформите сезон» у тех, кто уже на сезоне.
 *
 * Правила по запрошенному клубу:
 * 1. Бан → 403 CLUB_BLOCKED
 * 2. Админ → полный доступ к любому клубу (kind='admin')
 * 3. Клуб ТЕКУЩИЙ (startsAt <= now <= endsAt):
 *      - активная подписка И клуб в оплаченном наборе → kind='active', canPost
 *      - иначе → 403 SUBSCRIPTION_REQUIRED (paywall)
 * 4. Клуб БУДУЩИЙ (startsAt > now):
 *      - активная подписка И клуб в оплаченном наборе (напр. сезон оплатил
 *        вперёд) → kind='future', read-only (анонс, canPost=false)
 *      - иначе → 403 SUBSCRIPTION_REQUIRED
 * 5. Клуб АРХИВНЫЙ в календарном окне (endsAt < now <= конец след. месяца):
 *      - клуб в оплаченном наборе → kind='archive', canPost (активная подписка
 *        НЕ требуется: бонус-месяц положен и тому, кто не продлил)
 *      - клуб не оплачивался → 403 SUBSCRIPTION_REQUIRED
 * 6. Клуб СТАРЫЙ (now > конец архивного окна):
 *      - доступа нет никому кроме админа → 403 SUBSCRIPTION_REQUIRED
 *
 * Mute не блокирует чтение, только запись (canPost=false).
 *
 * Кладёт в req.club и req.clubAccess.
 */
const resolveClubAccess = async (req, _res, next) => {
  try {
    if (!req.user || !req.user.userId) {
      return next(new AppError('UNAUTHORIZED', 'Требуется авторизация', 401));
    }

    const requestedId =
      req.params.clubMonthId ||
      req.query.clubMonthId ||
      (req.body && req.body.clubMonthId);

    let club;
    if (requestedId) {
      if (!mongoose.Types.ObjectId.isValid(requestedId)) {
        return next(new AppError('NOT_FOUND', 'Неверный clubMonthId', 400));
      }
      club = await ClubMonth.findById(requestedId).lean();
    } else {
      const now = new Date();
      club = await ClubMonth.findOne({
        startsAt: { $lte: now },
        endsAt: { $gte: now },
      })
        .sort({ startsAt: -1 })
        .lean();
    }

    if (!club) {
      return next(new AppError('NOT_FOUND', 'Клуб не найден', 404));
    }

    const user = await User.findById(req.user.userId)
      .select(
        'subscriptionStatus subscriptionPlan subscriptionExpiresAt gracePeriodExpiresAt clubMonthsEntitled tier2MonthsEntitled clubChatForever role isBanned mutedUntil'
      )
      .lean();

    if (!user) {
      return next(new AppError('UNAUTHORIZED', 'Пользователь не найден', 401));
    }

    if (user.isBanned) {
      return next(
        new AppError(
          'CLUB_BLOCKED',
          'Ваш аккаунт заблокирован за нарушение правил',
          403
        )
      );
    }

    // Ядро проверки вынесено в computeClubAccess (общее с socket, аудит P11).
    const access = computeClubAccess(user, club, new Date());
    if (access) {
      // Встречи Тарифа 2 (ссылки Zoom — платный доступ) убираем из req.club,
      // чтобы они не ушли всем участницам вместе с клубом. Отдельно кладём в
      // req.clubMeetings: массив — если у неё Тариф 2 на этот клуб, null — нет.
      const clubWithoutMeetings = { ...club };
      delete clubWithoutMeetings.meetings;
      // Подкасты — без имён файлов (аудио только по signed URL).
      clubWithoutMeetings.podcasts = serializePodcasts(club);
      req.club = clubWithoutMeetings;
      req.clubAccess = access;
      req.clubMeetings = hasTier2ForClub(user, club, new Date())
        ? serializeMeetings(club)
        : null;
      return next();
    }

    // Нет подписки / не оплачен этот клуб / старый клуб → paywall.
    return next(
      new AppError(
        'SUBSCRIPTION_REQUIRED',
        'Для доступа к клубу нужна подписка',
        403
      )
    );
  } catch (err) {
    return next(err);
  }
};

/* ------------------------------------------------------------------ *
 *          ТАРИФ 2 «КЛУБ + ВСТРЕЧИ» (UPDATES-PLAN M, 28.10.2026)      *
 * ------------------------------------------------------------------ */

/**
 * Новый набор месяцев Тарифа 2 после транзакции подписки. Чистая функция —
 * вызывается из purchase.service.applyTransaction рядом с обновлением
 * clubMonthsEntitled и покрыта тестами (tests/tier2.test.js).
 *
 * - успешная оплата club.premium.* (status 'active', tier 'premium') →
 *   добавить оплаченные месяцы (+ месяц льготного периода, если он есть);
 * - возврат денег (status 'refunded') → снять оплаченные этой транзакцией
 *   месяцы, какой бы ни был tier: без клубного месяца Тариф 2 не имеет смысла,
 *   а клубный месяц при возврате снимается всегда;
 * - basic-оплата, истечение, отмена автопродления → набор не трогаем
 *   (переход на basic со следующего месяца не отбирает уже оплаченный).
 *
 * @param {string[]|undefined} current — user.tier2MonthsEntitled
 * @param {{ tier: string|null, status: string, grantedKeys: string[], graceKey?: string|null }} tx
 * @returns {string[]}
 */
function nextTier2Months(current, { tier, status, grantedKeys, graceKey = null }) {
  const keys = Array.isArray(current) ? [...current] : [];
  if (status === 'refunded') {
    return keys.filter((k) => !grantedKeys.includes(k));
  }
  if (status === 'active' && tier === 'premium') {
    [...grantedKeys, ...(graceKey ? [graceKey] : [])].forEach((k) => {
      if (!keys.includes(k)) {
        keys.push(k);
      }
    });
  }
  return keys;
}

/**
 * Есть ли у участницы Тариф 2 на этот клуб: доступ к самому клубу (ровно по
 * computeClubAccess, её не меняем) + месяц клуба в tier2MonthsEntitled.
 * Админ (Анна) видит встречи всегда.
 *
 * user — lean User с полями для computeClubAccess + tier2MonthsEntitled.
 */
function hasTier2ForClub(user, club, now = new Date()) {
  if (user.role === 'admin') {
    return true;
  }
  if (!computeClubAccess(user, club, now)) {
    return false;
  }
  return (user.tier2MonthsEntitled || []).includes(clubMonthKey(club));
}

/**
 * Встречи клуба для отдачи участнице. reminderSentAt — служебное поле
 * планировщика, наружу не нужно.
 */
/**
 * Подкасты Анны для приложения (UPDATES-PLAN PD): новые сверху, без
 * audioFilename. Аудио — GET /api/club/:id/podcasts/:podcastId/audio.
 */
function serializePodcasts(club, now = new Date()) {
  // Запланированные (publishedAt в будущем) не показываем (UPDATES-PLAN PS).
  return (club.podcasts || [])
    .filter((p) => !p.publishedAt || new Date(p.publishedAt).getTime() <= now.getTime())
    .map((p) => ({
      id: String(p._id),
      title: p.title,
      duration: p.duration || 0,
      publishedAt: p.publishedAt,
    }))
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
}

function serializeMeetings(club) {
  return (club.meetings || [])
    .map((m) => ({
      id: String(m._id),
      title: m.title,
      startsAt: m.startsAt,
      zoomUrl: m.zoomUrl,
    }))
    .sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
}

module.exports = {
  nextTier2Months,
  hasTier2ForClub,
  serializeMeetings,
  serializePodcasts,
  requireSubscription,
  requireAdmin,
  resolveClubAccess,
  computeClubAccess,
  archiveWindowEnd,
  planDurationMonths,
  clubMonthKeysForPurchase,
  coveredClubMonthKeys,
  clubMonthKey,
  clubMembersFilter,
};
