import 'package:shared_preferences/shared_preferences.dart';
import 'api_endpoints.dart';

/// Запасной адрес сервера для участниц, у которых провайдер режет соединения
/// с зарубежными хостингами (30.11.2026).
///
/// ru.chitatel.app — посредник в Москве (Selectel). Он передаёт трафик на
/// наш сервер без расшифровки, поэтому это тот же сервер, тот же API и та же
/// авторизация, просто другой путь до него.
///
/// Как работает:
/// - по умолчанию все запросы идут на основной адрес (api.chitatel.app);
/// - если запрос упал из-за сети (нет соединения, таймаут), ApiClient один
///   раз повторяет его на другом адресе. Получилось — этот адрес становится
///   текущим и запоминается на устройстве;
/// - через сутки приложение снова пробует основной адрес: если связь
///   наладилась, участница возвращается на него сама;
/// - пока работает запасной адрес, ссылки на аудио, картинки и голосовые в
///   ответах сервера (они приходят с адресом api.chitatel.app) переписываются
///   на ru.chitatel.app ([rewrite], [rewriteDeep]).
///
/// В сборках с другим API_BASE (локальная разработка) переключение выключено.
class HostSwitch {
  HostSwitch._();

  static final HostSwitch instance = HostSwitch._();

  static const String primaryHost = ApiEndpoints.host;
  static const String fallbackHost = 'https://ru.chitatel.app';
  static const String _prodHost = 'https://api.chitatel.app';

  static const String _prefKey = 'host_switch_fallback_since';
  static const Duration _retryPrimaryAfter = Duration(hours: 24);

  bool _useFallback = false;
  bool _loaded = false;
  Future<void>? _loading;

  /// Переключение возможно только в прод-сборке.
  bool get enabled => primaryHost == _prodHost;

  bool get useFallback => enabled && _useFallback;

  String get host => useFallback ? fallbackHost : primaryHost;

  String get apiBase => '$host/api';

  String get otherApiBase => '${useFallback ? primaryHost : fallbackHost}/api';

  /// true, если это один из двух наших базовых адресов API (запросы к чужим
  /// адресам не трогаем).
  bool isOurApiBase(String base) =>
      base == '$primaryHost/api' || base == '$fallbackHost/api';

  /// Загрузить сохранённое состояние (один раз за запуск).
  Future<void> ensureLoaded() {
    if (_loaded || !enabled) return Future.value();
    return _loading ??= _load();
  }

  Future<void> _load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final since = prefs.getInt(_prefKey);
      if (since != null) {
        final age = DateTime.now().millisecondsSinceEpoch - since;
        if (age < _retryPrimaryAfter.inMilliseconds) {
          _useFallback = true;
        } else {
          await prefs.remove(_prefKey);
        }
      }
    } catch (_) {
      // Нет доступа к хранилищу — работаем с основным адресом.
    }
    _loaded = true;
  }

  /// Зафиксировать адрес, на котором запрос прошёл.
  Future<void> settle({required bool fallback}) async {
    if (!enabled || _useFallback == fallback) return;
    _useFallback = fallback;
    try {
      final prefs = await SharedPreferences.getInstance();
      if (fallback) {
        await prefs.setInt(_prefKey, DateTime.now().millisecondsSinceEpoch);
      } else {
        await prefs.remove(_prefKey);
      }
    } catch (_) {
      // Не сохранили — до перезапуска всё равно работаем на новом адресе.
    }
  }

  /// true, если base — запасной адрес.
  bool isFallbackBase(String base) => base == '$fallbackHost/api';

  /// Ссылка с основного адреса → на запасной (если сейчас работает запасной
  /// или [toFallback] = true).
  String rewrite(String url, {bool? toFallback}) {
    if (!(toFallback ?? useFallback) || !url.startsWith(primaryHost)) return url;
    return fallbackHost + url.substring(primaryHost.length);
  }

  /// Переписать все ссылки внутри ответа сервера (Map / List / String).
  /// [toFallback] = true — переписывать, даже если адрес ещё не закреплён
  /// (ответ на повтор через запасной адрес).
  dynamic rewriteDeep(dynamic value, {bool? toFallback}) {
    final on = toFallback ?? useFallback;
    if (!on) return value;
    if (value is String) return rewrite(value, toFallback: true);
    if (value is List) {
      for (var i = 0; i < value.length; i++) {
        value[i] = rewriteDeep(value[i], toFallback: true);
      }
      return value;
    }
    if (value is Map) {
      for (final key in value.keys.toList()) {
        value[key] = rewriteDeep(value[key], toFallback: true);
      }
      return value;
    }
    return value;
  }
}
