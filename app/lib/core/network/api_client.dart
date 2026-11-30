import 'dart:convert';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'api_endpoints.dart';
import 'host_switch.dart';
import 'network_error.dart';
import '../storage/secure_storage.dart';
import '../../features/auth/providers/auth_provider.dart';

/// Dio HTTP клиент с JWT interceptor.
/// Источник: MASTER.md секция 7.2.1
///
/// - Добавляет Authorization header автоматически
/// - Проактивно рефрешит протухший access-токен ДО запроса
/// - На 401: пробует refresh → если fail → logout
///
/// Гонка параллельных 401 (фикс): когда несколько запросов уходят
/// одновременно (например, экран клуба шлёт club/current + историю чата +
/// mentionable разом) и у всех истёк access-токен, они получают 401 почти
/// одновременно. РАНЬШЕ: первый запускал refresh, а остальные, видя флаг
/// _isRefreshing, проваливались через handler.next(err) или повисали.
/// ТЕПЕРЬ: один refresh на всех, остальные 401 ждут его в очереди и
/// повторяются с новым токеном.
final apiClientProvider = Provider<ApiClient>((ref) {
  return ApiClient(ref);
});

class ApiClient {
  ApiClient(this._ref) {
    _dio = Dio(
      BaseOptions(
        baseUrl: ApiEndpoints.baseUrl,
        connectTimeout: const Duration(seconds: 15),
        receiveTimeout: const Duration(seconds: 15),
        headers: {'Content-Type': 'application/json'},
      ),
    );

    _dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: _onRequest,
        onResponse: _onResponse,
        onError: _onError,
      ),
    );
  }

  final Ref _ref;
  late final Dio _dio;

  /// Идёт ли сейчас обновление токена (один на всё приложение).
  bool _isRefreshing = false;

  /// Future текущего refresh — параллельные 401 ждут его, чтобы не запускать
  /// несколько refresh сразу. Возвращает новый accessToken или null (если
  /// refresh не удался → logout).
  Future<String?>? _refreshFuture;

  Dio get dio => _dio;

  /// Добавляем Authorization header если есть токен.
  /// Если access-токен уже протух — обновляем его ПРОАКТИВНО до отправки.
  ///
  /// Зачем: эндпоинты с optionalAuth (/api/home) НЕ возвращают 401 при
  /// протухшем токене — они молча считают юзера гостем. На холодном старте
  /// (access 15 мин уже истёк) это ломало персональные блоки на главной
  /// («Продолжить слушать») — они приходили пустыми до ручного рефреша.
  Future<void> _onRequest(
    RequestOptions options,
    RequestInterceptorHandler handler,
  ) async {
    // Запасной адрес (30.11.2026): запрос уходит на тот адрес, который сейчас
    // работает. Повтор на другом адресе (__host_retry__) уже несёт свой.
    final hosts = HostSwitch.instance;
    await hosts.ensureLoaded();
    if (options.extra['__host_retry__'] != true &&
        hosts.isOurApiBase(options.baseUrl)) {
      options.baseUrl = hosts.apiBase;
    }

    final storage = _ref.read(secureStorageProvider);
    var token = await storage.getAccessToken();

    if (token != null &&
        options.path != ApiEndpoints.refresh &&
        _isAccessTokenExpired(token)) {
      final refreshed = await _ensureRefreshed();
      if (refreshed != null) token = refreshed;
    }

    if (token != null) {
      options.headers['Authorization'] = 'Bearer $token';
    }
    handler.next(options);
  }

  /// true, если access-токен истёк (или истекает в ближайшие 10 секунд).
  /// Декодируем payload JWT и смотрим exp. При любой ошибке — false
  /// (не блокируем запрос; протухание всё равно поймает ветка 401 → refresh).
  bool _isAccessTokenExpired(String token) {
    try {
      final parts = token.split('.');
      if (parts.length != 3) return false;
      var payload = parts[1].replaceAll('-', '+').replaceAll('_', '/');
      switch (payload.length % 4) {
        case 2:
          payload += '==';
          break;
        case 3:
          payload += '=';
          break;
      }
      final map = jsonDecode(utf8.decode(base64.decode(payload)))
          as Map<String, dynamic>;
      final exp = map['exp'];
      if (exp is! int) return false;
      final expiryMs = exp * 1000;
      return DateTime.now().millisecondsSinceEpoch >= (expiryMs - 10000);
    } catch (_) {
      return false;
    }
  }

  /// Ответ пришёл через запасной адрес — ссылки на аудио и картинки в нём
  /// переписываем на него же (сервер отдаёт их с api.chitatel.app).
  void _onResponse(
    Response<dynamic> response,
    ResponseInterceptorHandler handler,
  ) {
    final hosts = HostSwitch.instance;
    if (hosts.isFallbackBase(response.requestOptions.baseUrl)) {
      response.data = hosts.rewriteDeep(response.data, toFallback: hosts.enabled);
    }
    handler.next(response);
  }

  /// Сеть не отвечает — один раз пробуем тот же запрос на другом адресе
  /// (основной ↔ запасной ru.chitatel.app). Получилось — запоминаем адрес.
  Future<Response<dynamic>?> _retryOnOtherHost(DioException err) async {
    final hosts = HostSwitch.instance;
    final opts = err.requestOptions;
    if (!hosts.enabled ||
        opts.extra['__host_retry__'] == true ||
        !hosts.isOurApiBase(opts.baseUrl) ||
        !isConnectionError(err)) {
      return null;
    }
    final otherBase = opts.baseUrl == hosts.apiBase ? hosts.otherApiBase : hosts.apiBase;
    try {
      opts.baseUrl = otherBase;
      opts.extra['__host_retry__'] = true;
      final response = await _dio.fetch<dynamic>(opts);
      // Ссылки в ответе уже переписаны в _onResponse (по baseUrl запроса).
      await hosts.settle(fallback: hosts.isFallbackBase(otherBase));
      return response;
    } catch (_) {
      return null;
    }
  }

  /// На 401 пробуем refresh token. Один refresh на все параллельные 401:
  /// первый запускает обновление, остальные ждут тот же _refreshFuture.
  Future<void> _onError(
    DioException err,
    ErrorInterceptorHandler handler,
  ) async {
    // Нет сети до основного адреса — пробуем запасной (и наоборот).
    if (err.response == null && isConnectionError(err)) {
      final viaOther = await _retryOnOtherHost(err);
      if (viaOther != null) return handler.resolve(viaOther);
      return handler.next(err);
    }

    // Не 401 — пропускаем дальше как есть.
    if (err.response?.statusCode != 401) {
      return handler.next(err);
    }

    // Защита от бесконечной петли: если это уже повторный запрос после
    // refresh (помечен флагом) и снова 401 — refresh не помог, logout.
    if (err.requestOptions.extra['__retried__'] == true) {
      await _logout();
      return handler.next(err);
    }

    // Сам запрос refresh-токена вернул 401 — не пытаемся рефрешить рекурсивно.
    if (err.requestOptions.path == ApiEndpoints.refresh) {
      await _logout();
      return handler.next(err);
    }

    // Получаем новый токен: либо запускаем refresh (первый), либо ждём уже
    // идущий (параллельные 401).
    final newToken = await _ensureRefreshed();

    if (newToken == null) {
      // refresh не удался → logout уже выполнен внутри _ensureRefreshed.
      return handler.next(err);
    }

    // Повторяем оригинальный запрос с новым токеном.
    try {
      final opts = err.requestOptions;
      opts.headers['Authorization'] = 'Bearer $newToken';
      opts.extra['__retried__'] = true;
      final retryResponse = await _dio.fetch(opts);
      return handler.resolve(retryResponse);
    } catch (e) {
      // Повтор тоже упал — отдаём ошибку дальше (UI покажет ErrorView).
      if (e is DioException) {
        return handler.next(e);
      }
      return handler.next(err);
    }
  }

  /// Гарантирует один refresh на все параллельные запросы. Возвращает новый
  /// accessToken, либо null если refresh не удался (тогда выполнен logout).
  Future<String?> _ensureRefreshed() {
    // Уже идёт refresh — ждём его результат.
    if (_isRefreshing && _refreshFuture != null) {
      return _refreshFuture!;
    }

    _isRefreshing = true;
    _refreshFuture = _doRefresh().whenComplete(() {
      _isRefreshing = false;
      _refreshFuture = null;
    });
    return _refreshFuture!;
  }

  /// Выполнить обновление токена. Возвращает новый accessToken или null.
  /// Использует отдельный Dio без interceptor'а (чтобы refresh-запрос не
  /// попал в этот же _onError при своём 401).
  Future<String?> _doRefresh() async {
    final storage = _ref.read(secureStorageProvider);
    final refreshToken = await storage.getRefreshToken();

    if (refreshToken == null) {
      await _logout();
      return null;
    }

    try {
      await HostSwitch.instance.ensureLoaded();
      final response = await Dio(
        BaseOptions(baseUrl: HostSwitch.instance.apiBase),
      ).post(
        ApiEndpoints.refresh,
        data: {'refreshToken': refreshToken},
      );

      if (response.statusCode == 200 && response.data['success'] == true) {
        final data = response.data['data'];
        await storage.saveTokens(
          accessToken: data['accessToken'],
          refreshToken: data['refreshToken'],
        );
        return data['accessToken'] as String;
      }

      await _logout();
      return null;
    } catch (e) {
      // Сетевой сбой (офлайн/таймаут) — НЕ разлогиниваем: сессия жива, просто
      // нет сети. Возвращаем null без logout; исходный запрос упадёт и UI
      // покажет экран 4.38 «Нет подключения». Разлогин только при реальном
      // отказе сервера (см. ветки выше: нет refresh-токена / не-200 ответ).
      if (isConnectionError(e)) return null;
      // S3: 429 (rate limit) и прочие не-auth ответы (5xx) на /auth/refresh —
      // тоже НЕ разлогиниваем: refresh-токен не отклонён, сервер просто
      // временно не отвечает. Исходный запрос вернёт ошибку, сессия остаётся.
      // Logout только когда сам refresh отвергнут: 401/403.
      if (e is DioException) {
        final code = e.response?.statusCode;
        if (code != 401 && code != 403) return null;
      }
      await _logout();
      return null;
    }
  }

  /// Сессия мертва (refresh не удался или refresh-токен отсутствует).
  /// Переводим приложение в гостя через AuthNotifier: он чистит хранилище +
  /// локальные флаги, сбрасывает кэш пользовательских провайдеров и ставит
  /// status=guest, после чего роутер сам уводит на экран входа. Без этого
  /// защищённые экраны показывали «что-то пошло не так» вместо логина.
  Future<void> _logout() async {
    await _ref.read(authProvider.notifier).sessionExpired();
  }
}
