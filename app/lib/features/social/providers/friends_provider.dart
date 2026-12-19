import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../services/social_service.dart';

/// Мои подписки, как в Instagram (19.12.2026, вместо друзей и заявок) —
/// одно состояние на всё приложение.
///
/// Здесь числа «подписчики / подписки» для вкладки «Профиль» и действия:
/// подписаться, отписаться, убрать подписчицу. После любого действия и
/// события сервера `friends:changed` (кто-то подписался или отписался)
/// числа перечитываются, а открытые профили и списки обновляются через
/// [socialRevisionProvider].
class FollowsState {
  const FollowsState({
    this.followers = 0,
    this.following = 0,
    this.loaded = false,
    this.failed = false,
  });

  final int followers;
  final int following;

  /// Хотя бы раз загрузили.
  final bool loaded;

  /// Последняя загрузка не удалась (старые числа остаются на экране).
  final bool failed;

  FollowsState copyWith({bool? loaded, bool? failed}) => FollowsState(
        followers: followers,
        following: following,
        loaded: loaded ?? this.loaded,
        failed: failed ?? this.failed,
      );
}

final followsProvider =
    StateNotifierProvider<FollowsNotifier, FollowsState>((ref) {
  return FollowsNotifier(ref);
});

/// Счётчик изменений подписок: открытые профили и списки слушают его и
/// перечитываются (кнопка «Подписаться / Вы подписаны», числа).
final socialRevisionProvider = StateProvider<int>((ref) => 0);

class FollowsNotifier extends StateNotifier<FollowsState> {
  FollowsNotifier(this._ref) : super(const FollowsState());

  final Ref _ref;
  Future<void>? _inFlight;
  bool _again = false;

  SocialService get _social => _ref.read(socialServiceProvider);

  /// Перечитать мои числа. Параллельные вызовы склеиваются: если загрузка
  /// уже идёт, после неё будет ровно ещё одна.
  Future<void> load() {
    if (_inFlight != null) {
      _again = true;
      return _inFlight!;
    }
    final run = _load();
    _inFlight = run;
    return run;
  }

  Future<void> _load() async {
    try {
      do {
        _again = false;
        try {
          final c = await _social.fetchCounts();
          if (!mounted) return;
          state = FollowsState(
            followers: c.followers,
            following: c.following,
            loaded: true,
          );
        } catch (_) {
          if (!mounted) return;
          state = state.copyWith(loaded: true, failed: true);
        }
      } while (_again && mounted);
    } finally {
      _inFlight = null;
    }
  }

  /// Что-то поменялось — перечитать числа и открытые профили и списки.
  Future<void> changed() async {
    if (!mounted) return;
    _ref.read(socialRevisionProvider.notifier).state++;
    await load();
  }

  /// Выход из аккаунта — чужие данные не держим.
  void clear() {
    if (!mounted) return;
    state = const FollowsState();
  }

  Future<FollowState> follow(String userId) async {
    try {
      return await _social.follow(userId);
    } finally {
      await changed();
    }
  }

  Future<FollowState> unfollow(String userId) async {
    try {
      return await _social.unfollow(userId);
    } finally {
      await changed();
    }
  }

  /// Убрать участницу из моих подписчиков.
  Future<FollowState> removeFollower(String userId) async {
    try {
      return await _social.removeFollower(userId);
    } finally {
      await changed();
    }
  }
}
