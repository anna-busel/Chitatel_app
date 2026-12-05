import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../services/social_service.dart';

/// Друзья и входящие заявки — одно состояние на всё приложение (05.12.2026).
///
/// Раньше каждый экран держал свою копию: приняли заявку в профиле —
/// список «Друзья» и вкладка «Профиль» показывали старое до перезахода.
/// Теперь экраны читают [friendsProvider], а любое действие (принять,
/// отклонить, удалить, отправить) и событие сервера `friends:changed`
/// перечитывают его, и всё меняется сразу.
class FriendsState {
  const FriendsState({
    this.friends = const [],
    this.requests = const [],
    this.loaded = false,
    this.failed = false,
  });

  final List<SocialPerson> friends;
  final List<FriendRequestItem> requests;

  /// Хотя бы раз загрузили (до этого экраны показывают загрузку).
  final bool loaded;

  /// Последняя загрузка не удалась (старые данные остаются на экране).
  final bool failed;

  FriendsState copyWith({
    List<SocialPerson>? friends,
    List<FriendRequestItem>? requests,
    bool? loaded,
    bool? failed,
  }) =>
      FriendsState(
        friends: friends ?? this.friends,
        requests: requests ?? this.requests,
        loaded: loaded ?? this.loaded,
        failed: failed ?? this.failed,
      );
}

final friendsProvider =
    StateNotifierProvider<FriendsNotifier, FriendsState>((ref) {
  return FriendsNotifier(ref);
});

/// Счётчик изменений дружбы: открытые профили слушают его и перечитываются
/// (статус «Вы друзья / Заявка отправлена», число друзей).
final socialRevisionProvider = StateProvider<int>((ref) => 0);

class FriendsNotifier extends StateNotifier<FriendsState> {
  FriendsNotifier(this._ref) : super(const FriendsState());

  final Ref _ref;
  Future<void>? _inFlight;
  bool _again = false;

  SocialService get _social => _ref.read(socialServiceProvider);

  /// Перечитать друзей и заявки. Параллельные вызовы склеиваются: если
  /// загрузка уже идёт, после неё будет ровно ещё одна.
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
          final results = await Future.wait([
            _social.fetchFriends(),
            _social.fetchRequests(),
          ]);
          if (!mounted) return;
          state = FriendsState(
            friends: results[0] as List<SocialPerson>,
            requests: results[1] as List<FriendRequestItem>,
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

  /// Что-то поменялось — перечитать список и открытые профили.
  Future<void> changed() async {
    if (!mounted) return;
    _ref.read(socialRevisionProvider.notifier).state++;
    await load();
  }

  /// Выход из аккаунта — чужие данные не держим.
  void clear() {
    if (!mounted) return;
    state = const FriendsState();
  }

  Future<void> accept(String requestId) async {
    // Заявка исчезает сразу, не дожидаясь сервера.
    _dropRequest(requestId);
    try {
      await _social.accept(requestId);
    } finally {
      await changed();
    }
  }

  Future<void> decline(String requestId) async {
    _dropRequest(requestId);
    try {
      await _social.decline(requestId);
    } finally {
      await changed();
    }
  }

  /// Удалить из друзей или отозвать свою заявку.
  Future<void> remove(String userId) async {
    try {
      await _social.remove(userId);
    } finally {
      await changed();
    }
  }

  /// Отправить заявку. Возвращает pending | accepted.
  Future<String> send(String userId) async {
    try {
      return await _social.sendRequest(userId);
    } finally {
      await changed();
    }
  }

  void _dropRequest(String requestId) {
    if (!mounted) return;
    state = state.copyWith(
      requests: state.requests.where((r) => r.id != requestId).toList(),
    );
  }
}
