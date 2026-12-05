import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;
import '../../../core/network/host_switch.dart';
import '../../../core/storage/secure_storage.dart';
import '../../auth/providers/auth_provider.dart';
import '../providers/friends_provider.dart';

/// Личные события в реальном времени (05.12.2026).
///
/// Пока пользователь вошёл, приложение держит одно подключение Socket.io без
/// клуба: сервер кладёт его в личную комнату `user:<id>` и присылает туда
/// `friends:changed` — пришла заявка, её приняли или отклонили, удалили из
/// друзей, заблокировали. В ответ перечитываем друзей и заявки
/// ([friendsProvider]) — меняются список «Друзья», точка на вкладке
/// «Профиль», карточка на вкладке и открытые профили.
///
/// Переподключение — как у чата клуба (club_socket_service.dart): нарастающие
/// паузы, токен заново из хранилища на каждой попытке, сразу при возврате из
/// фона. После каждого подключения тоже перечитываем: пока связи не было,
/// события могли пройти мимо.
final userEventsProvider = Provider<UserEventsService>((ref) {
  final service = UserEventsService(
    ref.read(secureStorageProvider),
    onChanged: () => ref.read(friendsProvider.notifier).changed(),
  );
  ref.listen<AuthState>(
    authProvider,
    (prev, next) {
      if (next.status == AuthStatus.authenticated) {
        if (prev?.status != AuthStatus.authenticated) service.start();
      } else if (next.status == AuthStatus.guest ||
          next.status == AuthStatus.initial) {
        service.stop();
        // Не во время сборки виджетов — следующим микрошагом.
        Future.microtask(() => ref.read(friendsProvider.notifier).clear());
      }
    },
    fireImmediately: true,
  );
  ref.onDispose(service.stop);
  return service;
});

class UserEventsService {
  UserEventsService(this._storage, {required this.onChanged});

  final SecureStorage _storage;
  final VoidCallback onChanged;

  static const List<int> _retryDelaysSeconds = [1, 2, 5, 10, 20, 30];

  io.Socket? _socket;
  Timer? _retryTimer;
  int _retryAttempt = 0;
  bool _running = false;
  _ResumeWatcher? _watcher;

  bool get isConnected => _socket?.connected == true;

  /// Вошли в аккаунт: подключаемся и держим связь.
  void start() {
    if (_running) return;
    _running = true;
    _retryAttempt = 0;
    final watcher = _ResumeWatcher(_onResumed);
    _watcher = watcher;
    WidgetsBinding.instance.addObserver(watcher);
    _connect();
  }

  /// Вышли из аккаунта: закрываем и больше не переподключаемся.
  void stop() {
    _running = false;
    _retryTimer?.cancel();
    _retryTimer = null;
    final watcher = _watcher;
    _watcher = null;
    if (watcher != null) WidgetsBinding.instance.removeObserver(watcher);
    _close();
  }

  Future<void> _connect() async {
    if (!_running) return;
    _retryTimer?.cancel();
    _close();

    final token = await _storage.getAccessToken();
    if (!_running) return;
    if (token == null || token.isEmpty) {
      _scheduleRetry();
      return;
    }

    final socket = io.io(
      HostSwitch.instance.host,
      io.OptionBuilder()
          .setTransports(['websocket'])
          // Своё соединение, не общее с чатом клуба (библиотека иначе
          // переиспользует подключение к тому же адресу).
          .enableForceNew()
          .disableAutoConnect()
          .disableReconnection()
          .setAuth({'token': token})
          .build(),
    );
    _socket = socket;

    socket.onConnect((_) {
      _retryAttempt = 0;
      _retryTimer?.cancel();
      // Пока связи не было, события могли пройти мимо.
      onChanged();
    });
    socket.onConnectError((err) {
      if (kDebugMode) debugPrint('[UserEvents] connect error: $err');
      _scheduleRetry();
    });
    socket.onDisconnect((_) => _scheduleRetry());
    socket.on('friends:changed', (_) => onChanged());

    socket.connect();
  }

  void _scheduleRetry() {
    if (!_running) return;
    if (_retryTimer?.isActive == true) return;
    final i = _retryAttempt < _retryDelaysSeconds.length
        ? _retryAttempt
        : _retryDelaysSeconds.length - 1;
    _retryAttempt++;
    _retryTimer = Timer(Duration(seconds: _retryDelaysSeconds[i]), () {
      if (_running && !isConnected) _connect();
    });
  }

  void _onResumed() {
    if (!_running) return;
    if (isConnected) {
      // Связь не рвалась, но в фоне события могли не дойти — перечитываем.
      onChanged();
      return;
    }
    _retryAttempt = 0;
    _connect();
  }

  void _close() {
    final s = _socket;
    _socket = null;
    s?.dispose();
  }
}

class _ResumeWatcher extends WidgetsBindingObserver {
  _ResumeWatcher(this.onResumed);

  final VoidCallback onResumed;

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) onResumed();
  }
}
