import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../auth/providers/auth_provider.dart';
import '../../feed/services/feed_service.dart';
import '../services/streak_service.dart';

/// Серия — одно состояние на всё приложение (I6, 13.12.2026): огонёк на
/// Главной, экран серии, счётчик в профиле и дневнике видят одно и то же.
class StreakState {
  const StreakState({this.info, this.loaded = false, this.failed = false});

  final StreakInfo? info;
  final bool loaded;
  final bool failed;

  int get current => info?.current ?? 0;
  bool get todayCounted => info?.todayCounted ?? false;
}

/// Пересоздаётся при входе и выходе: после смены аккаунта чужой серии не видно.
final streakProvider = StateNotifierProvider<StreakNotifier, StreakState>((ref) {
  ref.watch(authProvider.select((s) => s.status));
  return StreakNotifier(ref);
});

class StreakNotifier extends StateNotifier<StreakState> {
  StreakNotifier(this._ref) : super(const StreakState());

  final Ref _ref;
  bool _tzSent = false;

  StreakService get _service => _ref.read(streakServiceProvider);

  /// Загрузить серию. Первый раз за запуск сначала отправляет часовой пояс,
  /// чтобы сутки серии считались по времени участницы.
  Future<void> load() async {
    if (!_tzSent) {
      _tzSent = true;
      try {
        await _service.sendTimeZone();
      } catch (_) {
        _tzSent = false;
      }
    }
    try {
      final info = await _service.fetch();
      if (!mounted) return;
      state = StreakState(info: info, loaded: true);
    } catch (_) {
      if (!mounted) return;
      state = StreakState(info: state.info, loaded: state.loaded, failed: true);
    }
  }

  void _apply(StreakMarkResult r) {
    if (!mounted || r.streak == null) return;
    state = StreakState(info: r.streak, loaded: true);
  }

  /// «Сегодня читала». Ошибку пробрасывает экрану.
  Future<StreakMarkResult> markRead({int? pages}) async {
    final r = await _service.markRead(pages: pages);
    _apply(r);
    return r;
  }

  /// Фото книги за сегодня. Ошибку пробрасывает экрану.
  Future<StreakMarkResult> uploadPhoto(PreparedPhoto photo, {String caption = ''}) async {
    final r = await _service.uploadPhoto(photo, caption: caption);
    _apply(r);
    return r;
  }
}
