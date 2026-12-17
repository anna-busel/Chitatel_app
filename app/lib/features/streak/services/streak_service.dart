import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';
import '../../../core/network/api_endpoints.dart';
import '../../feed/services/feed_service.dart';

/// Серия дней чтения (UPDATES-PLAN I6/I7, 13.12.2026). Сервер: routes/streak.js.
///
///   GET  /api/streak        — серия, лучшая, заморозки, сегодня, 30 дней
///   POST /api/streak/read   — «Сегодня читала» {pages?}
///   POST /api/streak/photo  — фото книги за сегодня (multipart `photo`,
///                             `preview`, `caption`); с 18.12 публикуется в
///                             ленту на Главной (H7)
///
/// День засчитывают фото книги или «Сегодня читала», страницы по желанию
/// (Анна 13.12). Прослушивание день не засчитывает.

class StreakDay {
  const StreakDay({
    required this.date,
    required this.counted,
    required this.freezeUsed,
    required this.photo,
  });

  /// 'YYYY-MM-DD' по часовому поясу участницы.
  final String date;
  final bool counted;
  final bool freezeUsed;
  final bool photo;

  factory StreakDay.fromJson(Map<String, dynamic> j) => StreakDay(
        date: (j['date'] ?? '').toString(),
        counted: j['counted'] == true,
        freezeUsed: j['freezeUsed'] == true,
        photo: j['photo'] == true,
      );
}

class StreakInfo {
  const StreakInfo({
    required this.current,
    required this.best,
    required this.freezes,
    required this.freezesMax,
    required this.todayCounted,
    required this.today,
    required this.todayReadPages,
    required this.days,
    this.todayPhotoUrl,
  });

  final int current;
  final int best;
  final int freezes;
  final int freezesMax;
  final bool todayCounted;
  final String today;
  final int todayReadPages;
  final String? todayPhotoUrl;

  /// Последние 30 дней, от старых к новым.
  final List<StreakDay> days;

  static int _int(dynamic v) => v is num ? v.toInt() : 0;

  factory StreakInfo.fromJson(Map<String, dynamic> j) {
    final rawDays = j['days'] is List ? j['days'] as List : const [];
    final photo = (j['todayPhotoUrl'] ?? '').toString();
    return StreakInfo(
      current: _int(j['current']),
      best: _int(j['best']),
      freezes: _int(j['freezes']),
      freezesMax: j['freezesMax'] is num ? (j['freezesMax'] as num).toInt() : 2,
      todayCounted: j['todayCounted'] == true,
      today: (j['today'] ?? '').toString(),
      todayReadPages: _int(j['todayReadPages']),
      todayPhotoUrl: photo.isEmpty ? null : photo,
      days: rawDays
          .whereType<Map>()
          .map((d) => StreakDay.fromJson(d.cast<String, dynamic>()))
          .toList(),
    );
  }
}

/// Итог отметки дня: засчитан ли сейчас впервые и получена ли заморозка.
class StreakMarkResult {
  const StreakMarkResult({
    required this.newlyCounted,
    required this.freezeEarned,
    required this.streak,
  });

  final bool newlyCounted;
  final bool freezeEarned;
  final StreakInfo? streak;
}

final streakServiceProvider = Provider<StreakService>((ref) {
  return StreakService(ref.watch(apiClientProvider));
});

class StreakService {
  StreakService(this._api);

  final ApiClient _api;

  Map<String, dynamic> _data(dynamic body) {
    if (body is Map && body['data'] is Map) {
      return (body['data'] as Map).cast<String, dynamic>();
    }
    return const <String, dynamic>{};
  }

  StreakInfo? _streak(Map<String, dynamic> data) {
    final raw = data['streak'];
    return raw is Map ? StreakInfo.fromJson(raw.cast<String, dynamic>()) : null;
  }

  StreakMarkResult _mark(Response res) {
    final data = _data(res.data);
    return StreakMarkResult(
      newlyCounted: data['newlyCounted'] == true,
      freezeEarned: data['freezeEarned'] == true,
      streak: _streak(data),
    );
  }

  Future<StreakInfo?> fetch() async {
    final res = await _api.dio.get(ApiEndpoints.streak);
    return _streak(_data(res.data));
  }

  /// «Сегодня читала»; страницы по желанию.
  Future<StreakMarkResult> markRead({int? pages}) async {
    final res = await _api.dio.post(
      ApiEndpoints.streakRead,
      data: {if (pages != null && pages > 0) 'pages': pages},
    );
    return _mark(res);
  }

  /// Фото книги за сегодня: публикуется в ленту и засчитывает день. На
  /// экране серии показывается последнее фото дня.
  Future<StreakMarkResult> uploadPhoto(PreparedPhoto photo, {String caption = ''}) async {
    final form = await buildPhotoForm(photo, {
      if (caption.trim().isNotEmpty) 'caption': caption.trim(),
    });
    final res = await _api.dio.post(ApiEndpoints.streakPhoto, data: form);
    return _mark(res);
  }

  /// Часовой пояс для суток серии (I1). Пакета с IANA-именем пояса в
  /// приложении нет, поэтому шлём смещение от UTC как 'Etc/GMT∓N' (в IANA знак
  /// наоборот: UTC+4 — 'Etc/GMT-4'). Смещение не кратно часу (Индия, Иран) —
  /// не шлём, сервер считает по Москве.
  static String? currentTimeZone([DateTime? now]) {
    final offset = (now ?? DateTime.now()).timeZoneOffset;
    if (offset.inMinutes % 60 != 0) return null;
    final h = offset.inHours;
    if (h < -12 || h > 14) return null;
    if (h == 0) return 'Etc/GMT';
    return h > 0 ? 'Etc/GMT-$h' : 'Etc/GMT+${-h}';
  }

  Future<void> sendTimeZone() async {
    final tz = currentTimeZone();
    if (tz == null) return;
    await _api.dio.patch(ApiEndpoints.profile, data: {'timezone': tz});
  }
}
