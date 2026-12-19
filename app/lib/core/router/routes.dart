/// Константы маршрутов приложения ЧИТАТЕЛЬ.
/// Источник: MASTER.md секция 4.47
///
/// Использование: context.go(Routes.home) или context.push(Routes.book('123'))
class Routes {
  Routes._();

  // — Онбординг и Auth —
  static const String onboarding = '/onboarding';
  static const String login = '/login';
  static const String emailLogin = '/login/email';
  static const String register = '/register';
  static const String forgotPassword = '/forgot-password';
  // Персонализация после входа (задача 6.3): имя → опрос → страна/рассылка →
  // согласие на ИИ → push. Порядок цепочки задаётся навигацией самих экранов.
  static const String onboardingName = '/onboarding/name';
  static const String survey = '/survey';
  static const String onboardingExtra = '/onboarding/extra';
  static const String aiConsent = '/ai-consent';
  static const String pushConsent = '/push-consent';

  // — Главные табы (ShellRoute) —
  static const String home = '/home';
  static const String catalog = '/catalog';
  static const String club = '/club';
  static const String profile = '/profile';

  // — Экраны из профиля —
  static const String diary = '/diary';
  static const String editProfile = '/edit-profile';
  static const String myPurchases = '/my-purchases';
  static const String myProgress = '/my-progress';
  static const String manageSub = '/manage-sub';
  static const String deleteAccount = '/delete-account';
  static const String notificationSettings = '/notification-settings';
  static const String support = '/support';

  /// Заблокированные участницы (Фаза 6, A1). Единственный способ снять
  /// блокировку — Apple требует, чтобы она была обратимой.
  static const String blockedUsers = '/blocked-users';

  /// Смена пароля (P4, 05.11.2026) — только для входа по почте.
  static const String changePassword = '/change-password';

  /// «Привязать другую почту» (27.11.2026): подтверждение почты кодом.
  static const String purchaseEmail = '/purchase-email';

  /// Настройки (F6, 13.12.2026): меню профиля, подписка, ИИ-анализ, выход и
  /// удаление аккаунта переехали сюда из вкладки «Профиль» (шестерёнка).
  static const String settings = '/settings';

  /// «Добавить книгу» на полку (G4, 13.12.2026). В extra — открытая полка.
  static const String shelfAdd = '/shelf/add';

  /// Экран серии (I6, 13.12.2026): огонёк на Главной, счётчик в профиле.
  static const String streak = '/streak';

  /// Ссылка на сообщение чата клуба (CH2, 1.0.8): https://api.chitatel.app/m/<id>
  /// открывает приложение по Universal Links / App Links на этом пути.
  static const String messageLinkPath = '/m/:messageId';

  /// Профиль участницы (F5/F6, 30.11.2026).
  static String userProfile(String userId) => '/user/$userId';
  static const String userProfilePath = '/user/:id';

  /// Подписчики и подписки участницы (19.12.2026, вместо «Друзей»):
  /// /user/<id>/follows, вкладка «Подписки» — ?tab=following.
  static String userFollows(String userId, {bool following = false}) =>
      '/user/$userId/follows${following ? '?tab=following' : ''}';
  static const String userFollowsPath = '/user/:id/follows';

  // — Дневник (Фаза 5) —

  /// Экран анализа цитаты (4.25). Открывается из дневника.
  static String analysis(String quoteId) => '/analysis/$quoteId';
  static const String analysisPath = '/analysis/:quoteId';

  /// Еженедельный отчёт (4.26). Открывается из дневника.
  static const String weeklyReport = '/weekly-report';

  /// Ежемесячный отчёт (4.26). Открывается из дневника.
  static const String monthlyReport = '/monthly-report';

  // — Контент —
  static String book(String id) => '/book/$id';

  /// Подборка разборов из баннера на главной (UPDATES-PLAN T). Данные
  /// передаются через `extra` (BannerBooksArgs).
  static const String bannerBooks = '/banner-books';
  static const String bookPath = '/book/:id';

  /// «Все отзывы» о разборе (C3, 05.11.2026). Отдельный префикс, а не
  /// /book/:id/reviews — чтобы не пересекаться с маршрутом книги.
  static String bookReviews(String bookId) => '/book-reviews/$bookId';
  static const String bookReviewsPath = '/book-reviews/:id';
  static String player(String bookId) => '/player/$bookId';
  static const String playerPath = '/player/:bookId';
  static String package(String id) => '/package/$id';
  static const String packagePath = '/package/:id';
  static const String search = '/search';
  static const String paywall = '/paywall';
  static const String notifications = '/notifications';
}
