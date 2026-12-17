import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'routes.dart';
import '../../features/auth/providers/auth_provider.dart';
import '../../shared/widgets/app_bottom_bar.dart';
import '../../shared/widgets/guest_gate.dart';
import '../../core/theme/app_colors.dart';
import '../../features/auth/screens/login_screen.dart';
import '../../features/onboarding/screens/onboarding_slides_screen.dart';
import '../../features/onboarding/screens/name_screen.dart';
import '../../features/onboarding/screens/survey_screen.dart';
import '../../features/onboarding/screens/onboarding_extra_screen.dart';
import '../../features/auth/screens/email_login_screen.dart';
import '../../features/auth/screens/email_register_screen.dart';
import '../../features/auth/screens/forgot_password_screen.dart';
import '../../features/auth/screens/ai_consent_screen.dart';
import '../../features/auth/screens/push_permission_screen.dart';
import '../../features/home/screens/home_screen.dart';
import '../../features/home/screens/banner_books_screen.dart';
import '../../features/catalog/screens/catalog_screen.dart';
import '../../features/club/screens/club_screen.dart';
import '../../features/club/providers/club_unread_provider.dart';
import '../../features/book/screens/book_screen.dart';
import '../../features/book/screens/reviews_screen.dart';
import '../../features/search/screens/search_screen.dart';
import '../../features/catalog/screens/package_screen.dart';
import '../../features/player/screens/player_screen.dart';
import '../../features/player/widgets/mini_player.dart';
import '../../features/payments/screens/paywall_screen.dart';
import '../../features/notifications/screens/notifications_screen.dart';
import '../../features/diary/screens/diary_screen.dart';
import '../../features/diary/screens/analysis_screen.dart';
import '../../features/diary/screens/weekly_report_screen.dart';
import '../../features/diary/screens/monthly_report_screen.dart';
import '../../features/profile/screens/profile_screen.dart';
import '../../features/profile/screens/edit_profile_screen.dart';
import '../../features/profile/screens/my_purchases_screen.dart';
import '../../features/profile/screens/my_progress_screen.dart';
import '../../features/profile/screens/manage_sub_screen.dart';
import '../../features/profile/screens/notification_settings_screen.dart';
import '../../features/streak/screens/streak_screen.dart';
import '../../features/profile/screens/support_screen.dart';
import '../../features/profile/screens/blocked_users_screen.dart';
import '../../features/profile/screens/delete_account_screen.dart';
import '../../features/profile/screens/change_password_screen.dart';
import '../../features/profile/screens/purchase_email_screen.dart';
import '../../features/club/screens/message_link_screen.dart';
import '../../features/shelf/screens/add_shelf_book_screen.dart';
import '../../features/social/screens/friends_screen.dart';
import '../../features/social/screens/user_profile_screen.dart';
import '../../features/social/providers/friends_provider.dart';
import '../../features/social/services/user_events_service.dart';

// — Key для ShellRoute navigator —
final _rootNavigatorKey = GlobalKey<NavigatorState>();
final _shellNavigatorKey = GlobalKey<NavigatorState>();

/// Роутер приложения.
///
/// ⚠️ 12.07.2026 (Фаза 6, A6): все заглушки `_Placeholder` УДАЛЕНЫ — Apple
/// отклоняет сборки с экранами «в разработке». Профиль и его подэкраны теперь
/// настоящие (задача 6.2). Онбординг и опрос — волна 6Б (задача 6.3).
/// Экран разрешения push (4.8) и лента уведомлений (4.30) — задача 6.1,
/// теперь зарегистрированы.
final routerProvider = Provider<GoRouter>((ref) {
  return GoRouter(
    navigatorKey: _rootNavigatorKey,
    initialLocation: Routes.home,
    // Перепроверять redirect при смене auth-статуса (вход/выход/протухшая
    // сессия), чтобы гостя увести с защищённых экранов на вход (6.5).
    refreshListenable: _AuthRefresh(ref),
    redirect: (context, state) async {
      final prefs = await SharedPreferences.getInstance();
      final onboardingSeen = prefs.getBool('onboarding_seen') ?? false;
      final location = state.matchedLocation;

      // Первый запуск — на интро-слайды (MASTER 4.1, задача 6.3). Со слайдов
      // «Начать»/«Пропустить» ставят onboarding_seen и ведут на вход.
      if (!onboardingSeen &&
          location != Routes.onboarding &&
          location != Routes.login &&
          location != Routes.emailLogin &&
          location != Routes.register &&
          location != Routes.forgotPassword &&
          location != Routes.aiConsent &&
          location != Routes.pushConsent) {
        return Routes.onboarding;
      }

      // Задача 6.3: персонализация не пройдена (флаг ставится при входе по
      // onboardingCompleted с сервера, снимается после опроса/финиша) — держим
      // пользователя в цепочке онбординга, чтобы её нельзя было проскочить
      // холодным рестартом. Гостей не трогаем: флаг ставится только при входе.
      final onboardingPending = prefs.getBool('onboarding_pending') ?? false;
      const onboardingRoutes = [
        Routes.onboardingName,
        Routes.survey,
        Routes.onboardingExtra,
        Routes.aiConsent,
        Routes.pushConsent,
      ];
      if (onboardingPending &&
          onboardingSeen &&
          !onboardingRoutes.contains(location)) {
        return Routes.onboardingName;
      }

      // Auth-гейт (6.5): экраны, требующие аккаунт (дневник, отчёты, лента,
      // подэкраны профиля), гостю недоступны. Срабатывает только при твёрдом
      // статусе guest (не initial/loading — на старте сессия ещё не разрешена).
      // Клуб и Профиль здесь НЕ трогаем — у них своя внутритабовая заглушка
      // GuestGate. Целевой путь кладём в ?from, чтобы вернуться после входа.
      if (ref.read(authProvider).status == AuthStatus.guest &&
          _authRequiresAccount(location)) {
        return '${Routes.login}?from=${Uri.encodeComponent(location)}';
      }

      return null;
    },
    routes: [
      // — Auth (без tab bar) —
      // Интро-слайды (MASTER 4.1) — первый запуск, до входа.
      GoRoute(
        path: Routes.onboarding,
        builder: (context, state) => const OnboardingSlidesScreen(),
      ),
      GoRoute(
        path: Routes.login,
        builder: (context, state) => const LoginScreen(),
      ),
      GoRoute(
        path: Routes.emailLogin,
        builder: (context, state) => const EmailLoginScreen(),
      ),
      GoRoute(
        path: Routes.register,
        builder: (context, state) => const EmailRegisterScreen(),
      ),
      GoRoute(
        path: Routes.forgotPassword,
        // P3 (05.11.2026): в extra — почта, уже введённая на экране входа.
        builder: (context, state) => ForgotPasswordScreen(
          initialEmail: state.extra is String ? state.extra as String : null,
        ),
      ),
      // Онбординг после входа (задача 6.3): имя → опрос → страна/город/рассылка.
      GoRoute(
        path: Routes.onboardingName,
        builder: (context, state) => const NameScreen(),
      ),
      GoRoute(
        path: Routes.survey,
        builder: (context, state) => const SurveyScreen(),
      ),
      GoRoute(
        path: Routes.onboardingExtra,
        builder: (context, state) => const OnboardingExtraScreen(),
      ),
      // Согласие на ИИ (4.7, задача 5.3) — шаг онбординга после опроса.
      GoRoute(
        path: Routes.aiConsent,
        builder: (context, state) => const AiConsentScreen(),
      ),
      // Разрешение на push (4.8, задача 6.1) — шаг онбординга после согласия на ИИ.
      GoRoute(
        path: Routes.pushConsent,
        builder: (context, state) => const PushPermissionScreen(),
      ),

      // — Главные табы (ShellRoute с bottom bar + mini-player) —
      ShellRoute(
        navigatorKey: _shellNavigatorKey,
        builder: (context, state, child) {
          return _ScaffoldWithBottomBar(child: child);
        },
        routes: [
          GoRoute(
            path: Routes.home,
            pageBuilder: (context, state) => const NoTransitionPage(
              child: HomeScreen(),
            ),
          ),
          GoRoute(
            path: Routes.catalog,
            pageBuilder: (context, state) => const NoTransitionPage(
              child: CatalogScreen(),
            ),
          ),
          // Клуб требует аккаунт (контент по подписке) — гостю показываем
          // приглашение войти (GuestGate, задача 1.8). Авторизованному — клуб.
          GoRoute(
            path: Routes.club,
            pageBuilder: (context, state) => const NoTransitionPage(
              child: GuestGate(
                title: 'Клуб',
                message:
                    'Войдите, чтобы присоединиться к клубу: разборы, чат и ответы Анны.',
                child: ClubScreen(),
              ),
            ),
          ),
          // Профиль требует аккаунт — гостю приглашение войти (задача 1.8).
          GoRoute(
            path: Routes.profile,
            pageBuilder: (context, state) => const NoTransitionPage(
              child: GuestGate(
                title: 'Профиль',
                message:
                    'Войдите, чтобы открыть профиль, дневник и историю покупок.',
                child: ProfileScreen(),
              ),
            ),
          ),
        ],
      ),

      // — Экраны без tab bar —
      // CH2 (1.0.8): ссылка на сообщение чата клуба — найти клуб и открыть чат.
      GoRoute(
        path: Routes.messageLinkPath,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => MessageLinkScreen(
          messageId: state.pathParameters['messageId'] ?? '',
        ),
      ),
      GoRoute(
        path: Routes.bookPath,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) {
          final id = state.pathParameters['id'] ?? '';
          return BookScreen(bookId: id);
        },
      ),
      // Подборка из баннера на главной (UPDATES-PLAN T, 05.11.2026). Список
      // разборов приходит в extra вместе с баннером. Гостю открыт, как каталог.
      GoRoute(
        path: Routes.bannerBooks,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) {
          final extra = state.extra;
          return BannerBooksScreen(
            args: extra is BannerBooksArgs ? extra : null,
          );
        },
      ),
      // «Все отзывы» о разборе (C3, 05.11.2026). Гостю открыт: отзывы видны всем.
      GoRoute(
        path: Routes.bookReviewsPath,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) {
          final id = state.pathParameters['id'] ?? '';
          return ReviewsScreen(bookId: id);
        },
      ),
      GoRoute(
        path: Routes.playerPath,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) {
          final bookId = state.pathParameters['bookId'] ?? '';
          // Опциональные параметры из extra: { 'startPart': int, 'startPosition': int }
          // Используются при нажатии на конкретную часть в списке книги.
          final extra = state.extra;
          int? startPart;
          int? startPosition;
          if (extra is Map) {
            final part = extra['startPart'];
            if (part is int) startPart = part;
            final position = extra['startPosition'];
            if (position is int) startPosition = position;
          }
          return PlayerScreen(
            bookId: bookId,
            startPart: startPart,
            startPosition: startPosition,
          );
        },
      ),
      GoRoute(
        path: Routes.search,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const SearchScreen(),
      ),
      GoRoute(
        path: Routes.packagePath,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) {
          final id = state.pathParameters['id'] ?? '';
          return PackageScreen(packageId: id);
        },
      ),
      GoRoute(
        path: Routes.paywall,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const PaywallScreen(),
      ),
      // Лента уведомлений (4.30, задача 6.1) — открывается с колокольчика.
      GoRoute(
        path: Routes.notifications,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const NotificationsScreen(),
      ),

      // — Дневник (задача 5.3) —
      GoRoute(
        path: Routes.diary,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const DiaryScreen(),
      ),
      GoRoute(
        path: Routes.analysisPath,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) {
          final quoteId = state.pathParameters['quoteId'] ?? '';
          return AnalysisScreen(quoteId: quoteId);
        },
      ),
      GoRoute(
        path: Routes.weeklyReport,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const WeeklyReportScreen(),
      ),
      GoRoute(
        path: Routes.monthlyReport,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const MonthlyReportScreen(),
      ),

      // — Профильная зона (задача 6.2) —
      GoRoute(
        path: Routes.editProfile,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const EditProfileScreen(),
      ),
      GoRoute(
        path: Routes.myPurchases,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const MyPurchasesScreen(),
      ),
      GoRoute(
        path: Routes.myProgress,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const MyProgressScreen(),
      ),
      GoRoute(
        path: Routes.manageSub,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const ManageSubScreen(),
      ),
      GoRoute(
        path: Routes.notificationSettings,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const NotificationSettingsScreen(),
      ),
      GoRoute(
        path: Routes.support,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const SupportScreen(),
      ),
      // Настройки (F6, 13.12.2026): меню профиля из шестерёнки.
      GoRoute(
        path: Routes.settings,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const SettingsScreen(),
      ),
      // Добавить книгу на полку (G4, 13.12.2026).
      GoRoute(
        path: Routes.shelfAdd,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => AddShelfBookScreen(
          initialStatus: state.extra is String ? state.extra as String : null,
        ),
      ),
      // Серия (I6, 13.12.2026).
      GoRoute(
        path: Routes.streak,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const StreakScreen(),
      ),
      // Заблокированные участницы (A1) — единственный способ снять блокировку.
      GoRoute(
        path: Routes.blockedUsers,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const BlockedUsersScreen(),
      ),
      // Удаление аккаунта (4.34, Apple 5.1.1(v)).
      GoRoute(
        path: Routes.deleteAccount,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const DeleteAccountScreen(),
      ),
      // Смена пароля (P4, 05.11.2026) — пункт в профиле только для входа по почте.
      GoRoute(
        path: Routes.changePassword,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const ChangePasswordScreen(),
      ),
      // «Привязать другую почту» (27.11.2026).
      GoRoute(
        path: Routes.purchaseEmail,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const PurchaseEmailScreen(),
      ),
      // Друзья и профиль участницы (F5/F6, 30.11.2026).
      GoRoute(
        path: Routes.friends,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const FriendsScreen(),
      ),
      GoRoute(
        path: Routes.userProfilePath,
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) {
          final id = state.pathParameters['id'] ?? '';
          return UserProfileScreen(userId: id);
        },
      ),
    ],
  );
});

/// Экраны, требующие аккаунт (6.5). Гость на них → редирект на вход.
/// Клуб/Профиль сюда НЕ входят: у них внутритабовый GuestGate.
bool _authRequiresAccount(String location) {
  const authOnly = [
    Routes.diary,
    Routes.weeklyReport,
    Routes.monthlyReport,
    Routes.notifications,
    Routes.editProfile,
    Routes.myPurchases,
    Routes.myProgress,
    Routes.manageSub,
    Routes.notificationSettings,
    Routes.support,
    Routes.blockedUsers,
    Routes.settings,
    Routes.shelfAdd,
    Routes.streak,
    Routes.deleteAccount,
    Routes.changePassword,
    Routes.purchaseEmail,
    Routes.friends,
  ];
  if (authOnly.contains(location)) return true;
  // Анализ цитаты — с path-параметром (/analysis/:quoteId).
  if (location.startsWith('/analysis/')) return true;
  // Профиль участницы — только после регистрации (решение Анны 26.10).
  if (location.startsWith('/user/')) return true;
  // Ссылка на сообщение клуба (CH2) — чат только после входа.
  if (location.startsWith('/m/')) return true;
  return false;
}

/// Мост auth → go_router: смена статуса дёргает refreshListenable, роутер
/// перепроверяет redirect (6.5 — отзыв Apple Sign In / истёкшая сессия).
class _AuthRefresh extends ChangeNotifier {
  _AuthRefresh(Ref ref) {
    ref.listen<AuthState>(authProvider, (_, __) => notifyListeners());
  }
}

/// Scaffold с bottom bar для табовых экранов.
///
/// Layout (снизу вверх):
/// - bottom bar (4 таба, AppBottomBar)
/// - mini-player (виден только когда что-то играет, MiniPlayer)
/// - content (child)
///
/// MiniPlayer сам отображается/скрывается через ref.watch(playerUiStateProvider).
/// Когда плеер пуст — возвращает SizedBox.shrink, не занимая места.
///
/// ⚠️ D2 ANDROID-PLAN (09.09.2026): системная кнопка «Назад».
/// На Android она есть на каждом экране, и на корневой вкладке ей нечего
/// закрывать — приложение просто свернулось бы. Принятое поведение —
/// стандартное для Android: с любой вкладки «Назад» ведёт на «Главную», с
/// «Главной» — выходит из приложения. На iOS системной кнопки нет, и
/// PopScope на корневом маршруте там ни на что не влияет (закрывать нечего),
/// поэтому поведение iOS не меняется.
///
/// PopScope стоит на оболочке, а не на вложенных экранах: у них свои
/// маршруты, и «Назад» на них закрывает страницу как обычно. Сюда обработка
/// доходит, только когда закрывать больше нечего.
class _ScaffoldWithBottomBar extends StatelessWidget {
  const _ScaffoldWithBottomBar({required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop) return;
        if (_currentIndex(context) != 0) {
          context.go(Routes.home);
        } else {
          SystemNavigator.pop();
        }
      },
      child: Scaffold(
        backgroundColor: AppColors.background,
        body: SafeArea(bottom: false, child: child),
        bottomNavigationBar: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const MiniPlayer(),
            // V4 (1.0.5): точка на «Клубе», если в чатах клубов есть новые.
            // Первое чтение clubUnreadProvider здесь же запускает подсчёт.
            // 05.12.2026: точка на «Профиле» — входящие заявки в друзья.
            // userEventsProvider держит личное подключение к серверу, пока
            // пользователь вошёл: заявки и дружба обновляются сразу.
            Consumer(
              builder: (context, ref, _) {
                ref.watch(userEventsProvider);
                return AppBottomBar(
                  currentIndex: _currentIndex(context),
                  onTap: (index) => _onTabTap(context, index),
                  clubHasUnread: ref.watch(
                    clubUnreadProvider.select((s) => s.total > 0),
                  ),
                  profileHasDot: ref.watch(
                    friendsProvider.select((s) => s.requests.isNotEmpty),
                  ),
                );
              },
            ),
          ],
        ),
      ),
    );
  }

  int _currentIndex(BuildContext context) {
    final location = GoRouterState.of(context).matchedLocation;
    if (location.startsWith(Routes.home)) return 0;
    if (location.startsWith(Routes.catalog)) return 1;
    if (location.startsWith(Routes.club)) return 2;
    if (location.startsWith(Routes.profile)) return 3;
    return 0;
  }

  void _onTabTap(BuildContext context, int index) {
    switch (index) {
      case 0:
        context.go(Routes.home);
      case 1:
        context.go(Routes.catalog);
      case 2:
        context.go(Routes.club);
      case 3:
        context.go(Routes.profile);
    }
  }
}
