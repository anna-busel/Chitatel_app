import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../network/api_client.dart';
import '../router/app_router.dart';
import '../router/routes.dart';
import 'purchase_target.dart';
import '../../features/auth/providers/auth_provider.dart';
import 'firebase_android_options.dart';
import '../../features/club/providers/club_provider.dart';

/// Push (задача 6.1; Android — C3–C5 ANDROID-PLAN, 16.10.2026).
///
/// iOS — APNs без Firebase: нативный токен приходит из AppDelegate.swift
/// через MethodChannel 'chitatel/push'. Поведение iOS не менялось.
///
/// Android — FCM через firebase_messaging (Kotlin-сторона не нужна): токен,
/// разрешение (Android 13+) и тапы берутся из плагина, Firebase запускается
/// опциями из firebase_android_options.dart. Пока опции не заполнены, пуши
/// на Android тихо выключены.
///
/// Общее: токен регистрируется на бэкенде с платформой, тап ведёт на экран.
/// Настройки типов уважаются на сервере.
final pushServiceProvider = Provider<PushService>((ref) => PushService(ref));

bool get _isAndroid => defaultTargetPlatform == TargetPlatform.android;

class PushService {
  PushService(this._ref) {
    _channel.setMethodCallHandler(_onNativeCall);
  }

  final Ref _ref;
  static const MethodChannel _channel = MethodChannel('chitatel/push');

  /// Android: свой канал из MainActivity.kt (17.10.2026) — включены ли
  /// уведомления у приложения и открыть их системные настройки.
  static const MethodChannel _settingsChannel =
      MethodChannel('chitatel/settings');

  /// Флаг «окно разрешения уже показывали» — спрашиваем один раз.
  static const String _askedKey = 'push_permission_asked';

  // POST /api/notifications/register. Путь держим локально, чтобы не трогать
  // общий api_endpoints.dart (baseUrl уже содержит /api).
  static const String _registerPath = '/notifications/register';

  // ── Android: FCM ──

  bool _fcmReady = false;

  /// Идущий запуск Firebase: параллельные вызовы (старт + экран настроек)
  /// ждут один и тот же, иначе второй initializeApp падает с duplicate-app.
  Future<bool>? _fcmInit;

  /// Подписки на токен и тапы ставим один раз, даже если запуск повторяли.
  bool _fcmListening = false;

  /// Предел ожидания шагов Firebase: зависший FCM не должен вешать экран
  /// настроек уведомлений. По таймауту — как будто пушей нет.
  static const _fcmTimeout = Duration(seconds: 10);

  /// Однократный запуск Firebase и подписок FCM. false — Android-пуши
  /// недоступны (опции не заполнены / Firebase не поднялся); вызывающий
  /// тогда ведёт себя как без пушей.
  Future<bool> _ensureFcm() {
    if (_fcmReady) return Future.value(true);
    if (!_isAndroid || !kFirebaseAndroidConfigured) return Future.value(false);
    return _fcmInit ??= _startFcm().whenComplete(() => _fcmInit = null);
  }

  Future<bool> _startFcm() async {
    try {
      if (Firebase.apps.isEmpty) {
        await Firebase.initializeApp(options: firebaseAndroidOptions)
            .timeout(_fcmTimeout);
      }
      final messaging = FirebaseMessaging.instance;
      if (!_fcmListening) {
        _fcmListening = true;
        // Токен FCM может смениться (переустановка, очистка данных) —
        // сразу сообщаем серверу.
        messaging.onTokenRefresh.listen(_registerToken);
        // Тап по уведомлению, когда приложение было в фоне.
        FirebaseMessaging.onMessageOpenedApp
            .listen((message) => _handleTap(message.data));
        // Приложение открыто: Android сам уведомление не показывает — показываем
        // плашку внизу экрана с кнопкой «Открыть» (01.11.2026).
        FirebaseMessaging.onMessage.listen(_showInApp);
      }
      // Тап, которым приложение запустили из закрытого состояния. Запуск идёт
      // после runApp — переходим на следующем кадре и сами его заказываем.
      final initial =
          await messaging.getInitialMessage().timeout(_fcmTimeout);
      if (initial != null) {
        final data = initial.data;
        WidgetsBinding.instance.addPostFrameCallback((_) => _handleTap(data));
        WidgetsBinding.instance.ensureVisualUpdate();
      }
      _fcmReady = true;
      return true;
    } catch (_) {
      return false;
    }
  }

  /// Android: включены ли уведомления у приложения в системе. Не зависит от
  /// Firebase — экран настроек показывает честное состояние, даже если FCM
  /// не поднялся.
  Future<bool> androidNotificationsEnabled() async {
    try {
      return await _settingsChannel
              .invokeMethod<bool>('areNotificationsEnabled') ??
          false;
    } catch (_) {
      return false;
    }
  }

  /// Android: открыть системные настройки уведомлений Читателя. Нужна, когда
  /// окно разрешения Android больше не показывает, и чтобы выключить
  /// уведомления — само приложение выключить их не может.
  Future<void> openSystemNotificationSettings() async {
    try {
      await _settingsChannel.invokeMethod('openNotificationSettings');
    } catch (_) {}
  }

  /// «Не сейчас» на экране онбординга — тоже ответ: больше не спрашиваем
  /// сами, включить можно в настройках уведомлений (17.10.2026).
  Future<void> markPermissionAsked() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setBool(_askedKey, true);
    } catch (_) {}
  }

  /// Android: один раз после входа показываем окно «Разрешить уведомления?»
  /// тем, кого ещё не спрашивали (старые аккаунты онбординг-экран не видели).
  /// Новичков не трогаем, пока идёт онбординг: там свой экран с запросом.
  Future<void> _askOnceIfNeeded() async {
    final prefs = await SharedPreferences.getInstance();
    if (prefs.getBool(_askedKey) ?? false) return;
    if (prefs.getBool('onboarding_pending') ?? false) return;
    await _requestAndroid();
  }

  bool _isGranted(AuthorizationStatus status) =>
      status == AuthorizationStatus.authorized ||
      status == AuthorizationStatus.provisional;

  /// Android: разрешение (системный диалог на Android 13+, на старых
  /// разрешено сразу) + регистрация токена FCM на бэкенде.
  Future<bool> _requestAndroid() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setBool(_askedKey, true);
    } catch (_) {}
    if (!await _ensureFcm()) return false;
    try {
      final messaging = FirebaseMessaging.instance;
      final settings = await messaging.requestPermission();
      final granted = _isGranted(settings.authorizationStatus);
      if (granted) {
        final token = await messaging.getToken().timeout(_fcmTimeout);
        if (token != null && token.isNotEmpty) await _registerToken(token);
      }
      return granted;
    } catch (_) {
      return false;
    }
  }

  /// Запрашивает разрешение и регистрирует устройство в APNs (экран 4.8).
  /// Возвращает true, если пользователь разрешил. Токен придёт асинхронно
  /// через onToken и будет отправлен на бэкенд.
  /// Android: то же через FCM, токен регистрируется сразу.
  Future<bool> requestPermissionAndRegister() async {
    if (_isAndroid) return _requestAndroid();
    try {
      final granted =
          await _channel.invokeMethod<bool>('requestPermissionAndRegister');
      return granted ?? false;
    } on PlatformException {
      return false;
    } on MissingPluginException {
      return false;
    }
  }

  /// Текущий статус разрешения на уведомления (задача 6.1, умная кнопка):
  /// 'authorized' | 'provisional' | 'denied' | 'notDetermined' | 'unknown'.
  /// 'unknown' — канал недоступен / не iOS; экран настроек тогда показывает
  /// запрос как прежде (безопасный дефолт).
  Future<String> getPermissionStatus() async {
    if (_isAndroid) {
      // Android не различает «не спрашивали» и «запретили» до первого
      // запроса, поэтому всё, что не «разрешено», отдаём как notDetermined:
      // экран настроек покажет кнопку запроса, а если запрет окончательный —
      // после запроса подскажет путь в системные настройки.
      // 17.10.2026: состояние берём у самой системы, а не у Firebase.
      return await androidNotificationsEnabled()
          ? 'authorized'
          : 'notDetermined';
    }
    try {
      final status =
          await _channel.invokeMethod<String>('getNotificationStatus');
      return status ?? 'unknown';
    } on PlatformException {
      return 'unknown';
    } on MissingPluginException {
      return 'unknown';
    }
  }

  /// Тихо переустанавливает токен на бэкенде (вызывается при старте, если юзер
  /// авторизован и разрешение уже выдано ранее).
  Future<void> refreshToken() async {
    if (_isAndroid) {
      // Firebase поднимаем и гостю: нужен приём тапа по уведомлению.
      if (!await _ensureFcm()) return;
      if (_ref.read(authProvider).status != AuthStatus.authenticated) return;
      try {
        // Без разрешения токен не регистрируем. Тех, кого ещё ни разу не
        // спрашивали, спрашиваем один раз (17.10.2026).
        if (!await androidNotificationsEnabled()) {
          await _askOnceIfNeeded();
          return;
        }
        final messaging = FirebaseMessaging.instance;
        final token = await messaging.getToken().timeout(_fcmTimeout);
        if (token != null && token.isNotEmpty) await _registerToken(token);
      } catch (_) {
        // Не критично — повторим при следующем запуске.
      }
      return;
    }
    if (_ref.read(authProvider).status != AuthStatus.authenticated) return;
    try {
      final token = await _channel.invokeMethod<String>('getToken');
      if (token != null && token.isNotEmpty) {
        await _registerToken(token);
      }
    } on PlatformException {
      // токен ещё не выдан — придёт через onToken после выдачи разрешения
    } on MissingPluginException {
      // не iOS / канал недоступен
    }
  }

  Future<void> _onNativeCall(MethodCall call) async {
    switch (call.method) {
      case 'onToken':
        final token = call.arguments as String?;
        if (token != null && token.isNotEmpty) {
          await _registerToken(token);
        }
      case 'onTap':
        final raw = call.arguments;
        final data = raw is Map
            ? raw.map((k, v) => MapEntry(k.toString(), v))
            : <String, dynamic>{};
        _handleTap(data);
      case 'onTokenError':
        // Ошибку регистрации в APNs для MVP не логируем.
        break;
    }
  }

  Future<void> _registerToken(String token) async {
    // Регистрируем только под авторизованным юзером — эндпоинт требует токен.
    if (_ref.read(authProvider).status != AuthStatus.authenticated) return;
    try {
      final api = _ref.read(apiClientProvider);
      await api.dio.post(
        _registerPath,
        data: {'pushToken': token, 'platform': _isAndroid ? 'android' : 'ios'},
      );
    } catch (_) {
      // Не критично — повторим при следующем входе/запуске.
    }
  }

  /// Пуш пришёл, пока приложение на экране: плашка с заголовком и текстом.
  void _showInApp(RemoteMessage message) {
    try {
      final title =
          message.notification?.title ?? message.data['title']?.toString() ?? '';
      final body =
          message.notification?.body ?? message.data['body']?.toString() ?? '';
      if (title.isEmpty && body.isEmpty) return;
      final ctx =
          _ref.read(routerProvider).routerDelegate.navigatorKey.currentContext;
      if (ctx == null) return;
      final messenger = ScaffoldMessenger.maybeOf(ctx);
      if (messenger == null) return;
      final data = Map<String, dynamic>.from(message.data);
      messenger.showSnackBar(
        SnackBar(
          content: Text(
            [title, body].where((s) => s.isNotEmpty).join('\n'),
            maxLines: 3,
            overflow: TextOverflow.ellipsis,
          ),
          duration: const Duration(seconds: 6),
          behavior: SnackBarBehavior.floating,
          action: SnackBarAction(
            label: 'Открыть',
            onPressed: () => _handleTap(data),
          ),
        ),
      );
    } catch (_) {
      // Плашка — удобство: если показать не вышло, пуш всё равно в ленте.
    }
  }

  void _handleTap(Map<String, dynamic> data) {
    final router = _ref.read(routerProvider);
    // Открываем целевой экран поверх главной: сначала go(home) — чтобы в стеке
    // была база с таб-баром, затем push(target) — чтобы работал «Назад»
    // (иначе экран открывается одиночной страницей без выхода, Guideline 4.0).
    void openOverHome(String target) {
      router.go(Routes.home);
      router.push(target);
    }

    switch (data['type']) {
      case 'ai_ready':
        openOverHome(Routes.diary);
      case 'weekly_report':
        openOverHome(Routes.weeklyReport);
      case 'monthly_report':
        openOverHome(Routes.monthlyReport);
      case 'news':
        openOverHome(Routes.notifications);
      // Задача 6.1: ответы/упоминания в чате и ответ Анны в Q&A ведут в клуб.
      case 'chat_reply':
      case 'mention':
      case 'qa_answer':
      // Тариф 2: «через час встреча с Анной» — карточка встречи в клубе.
      case 'club_meeting':
      // PD (30.11.2026): «Новый подкаст Анны» — клуб, вкладка «Разборы».
      case 'club_podcast':
        router.go(Routes.club);
      // Дайджест Анне «N новых вопросов в чате клуба» — сразу вкладка «Чат».
      case 'qa_digest':
        _ref.read(clubOpenChatRequestProvider.notifier).state = true;
        router.go(Routes.club);
      // Новая подписчица (19.12.2026) и старые пуши о дружбе (F7) → профиль.
      case 'new_follower':
      case 'friend_request':
      case 'friend_accepted':
        {
          final uid = (data['userId'] ?? '').toString();
          openOverHome(uid.isNotEmpty ? Routes.userProfile(uid) : Routes.notifications);
        }
      // K2: пуш о покупке — экран книги / пейвол клуба (на Android — клуб).
      case 'purchase':
        _openPurchase(data);
      default:
        router.go(Routes.home);
    }
  }

  /// K2: куда ведёт пуш `purchase` — см. purchase_target.dart. Пока ищем книгу
  /// по slug, показываем главную, чтобы тап не выглядел «пустым».
  Future<void> _openPurchase(Map<String, dynamic> data) async {
    final router = _ref.read(routerProvider);
    router.go(Routes.home);
    final target = await resolvePurchaseTarget(_ref, data);
    if (target.isTab) {
      router.go(target.location);
    } else {
      router.push(target.location);
    }
  }
}
