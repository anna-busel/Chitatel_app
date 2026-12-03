import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'core/theme/app_theme.dart';
import 'core/router/app_router.dart';
import 'shared/widgets/fit_or_scroll.dart';
import 'core/services/push_service.dart';
import 'features/auth/providers/auth_provider.dart';
import 'features/player/services/audio_service.dart';
import 'features/player/services/cover_cache.dart';
import 'features/player/services/player_api_service.dart';
import 'features/player/services/progress_service.dart';

void main() async {
  // AudioService.init требует WidgetsBinding и должен быть вызван до runApp.
  WidgetsFlutterBinding.ensureInitialized();

  // Создаём ProviderContainer заранее, чтобы получить доступ к зависимостям
  // (apiClient, secureStorage) для инициализации AudioHandler-а ДО runApp.
  // Тот же контейнер потом передаётся в UncontrolledProviderScope, чтобы
  // всё дерево виджетов использовало единое состояние Riverpod.
  final container = ProviderContainer();

  // Проверяем сохранённые токены при старте (checkAuth). БЕЗ этого вызова
  // authProvider навсегда остаётся в статусе initial при холодном старте —
  // и GuestGate (обёртка Клуба/Профиля) показывает вечную крутилку, т.к.
  // не понимает, авторизован юзер или гость. Это и был баг «белый экран
  // клуба после перезахода»: при свежем логине статус ставился вручную
  // (authenticated), а при перезаходе checkAuth никто не звал → initial →
  // вечная загрузка. checkAuth читает токены из хранилища (без сети, быстро),
  // выставляет authenticated/guest.
  await container.read(authProvider.notifier).checkAuth();

  // Инициализируем AudioHandler. Это singleton, доступный из любого места
  // через ChitatelAudioHandler.instance, и через audioHandlerProvider в Riverpod.
  await initChitatelAudio(
    apiService: container.read(playerApiServiceProvider),
    progressService: container.read(progressServiceProvider),
    coverCache: container.read(coverCacheProvider),
  );

  // Push-сервис (задача 6.1): создание провайдера ставит обработчик нативного
  // канала APNs (приём токена и тапов). Если юзер уже авторизован и
  // разрешение выдано — тихо переустанавливаем токен на бэкенде.
  await container.read(pushServiceProvider).refreshToken();

  runApp(UncontrolledProviderScope(
    container: container,
    child: const ChitatelApp(),
  ));
}

class ChitatelApp extends ConsumerStatefulWidget {
  const ChitatelApp({super.key});

  @override
  ConsumerState<ChitatelApp> createState() => _ChitatelAppState();
}

class _ChitatelAppState extends ConsumerState<ChitatelApp>
    with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState lifecycleState) {
    // При возвращении приложения на передний план перечитываем
    // пользовательские данные (подписка / доступ к разборам / клуб), чтобы
    // изменения (в т.ч. выданные вручную из админки) применялись без полного
    // перезапуска приложения. См. AuthNotifier.refreshOnResume.
    if (lifecycleState == AppLifecycleState.resumed) {
      ref.read(authProvider.notifier).refreshOnResume();
    }
  }

  @override
  Widget build(BuildContext context) {
    final router = ref.watch(routerProvider);

    return MaterialApp.router(
      title: 'ЧИТАТЕЛЬ',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light,
      routerConfig: router,
      // Крупный шрифт iOS/Android поддерживаем, но не больше самого крупного
      // обычного размера iOS (×1,35, «Увеличенный текст» на последнем делении
      // без сверхкрупных режимов). Сверхкрупные режимы (до ×3) ломают вёрстку;
      // при обычном шрифте (×1,0) ничего не меняется. 03.12.2026.
      builder: (context, child) {
        final mq = MediaQuery.of(context);
        return MediaQuery(
          data: mq.copyWith(
            textScaler: mq.textScaler.clamp(maxScaleFactor: AppTextScale.max),
          ),
          child: child ?? const SizedBox.shrink(),
        );
      },
    );
  }
}
