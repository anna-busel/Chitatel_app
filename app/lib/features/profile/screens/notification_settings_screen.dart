import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/constants/app_spacing.dart';
import '../../../core/services/push_service.dart';
import '../../../shared/widgets/error_view.dart';
import '../providers/profile_provider.dart';
import '../services/profile_service.dart';

/// Статус разрешения на уведомления (задача 6.1, умная кнопка). autoDispose —
/// перечитывается при каждом открытии экрана. 'unknown' (канал недоступен / не
/// iOS) трактуем как «можно показать запрос» — безопасный дефолт.
final _pushStatusProvider = FutureProvider.autoDispose<String>((ref) async {
  return ref.read(pushServiceProvider).getPermissionStatus();
});

/// Настройки уведомлений (экран 4.31, задача 6.2).
///
/// Тумблеры сохраняются на сервере (User.pushSettings). Отправитель push
/// (push.service) читает эти флаги перед отправкой. «Отчёты» гейтит недельный
/// и месячный отчёты; «Новости» — анонсы сезона и новинки клуба.
///
/// В футере — действие «Запросить разрешение на этом устройстве», показываемое
/// по статусу разрешения (задача 6.1, умная кнопка): если разрешено — прячем;
/// отказано — ведём в системные настройки телефона; не спрашивали — запрос.
/// Нужно для тех, кто нажал «Не сейчас» на онбординге (4.8) или вошёл мимо:
/// пока приложение ни разу не запросило разрешение, iOS даже не показывает
/// раздел уведомлений приложения в Настройках, и пуши не приходят.
/// 12.09.2026 (D4 ANDROID-PLAN): подсказки про системные настройки были
/// написаны под iPhone («Настройки iPhone → Уведомления → ЧИТАТЕЛЬ»), и на
/// Android человек искал бы несуществующий пункт. Путь теперь по платформе.
String get _systemSettingsPath => defaultTargetPlatform == TargetPlatform.android
    ? 'Настройки телефона → Приложения → ЧИТАТЕЛЬ → Уведомления'
    : 'Настройки iPhone → Уведомления → ЧИТАТЕЛЬ';

class NotificationSettingsScreen extends ConsumerWidget {
  const NotificationSettingsScreen({super.key});

  static const List<_Setting> _settings = [
    _Setting(
      key: 'dailyQuote',
      title: 'Мысль дня',
      subtitle: 'Короткая цитата с идеей на день',
    ),
    _Setting(
      key: 'aiReady',
      title: 'Разбор цитаты готов',
      subtitle: 'Когда ИИ закончил анализ вашей цитаты',
    ),
    _Setting(
      key: 'reports',
      title: 'Отчёты',
      subtitle: 'Недельные и месячные итоги ваших цитат',
    ),
    _Setting(
      key: 'news',
      title: 'Новости',
      subtitle: 'Анонсы сезонов и новинки клуба',
    ),
    _Setting(
      key: 'chatMessages',
      title: 'Ответы в клубе',
      subtitle: 'Ответ на ваше сообщение или вопрос',
    ),
    // Пуши чата клуба (решение Анны 07.11.2026). Сервер шлёт их, только если
    // включены и этот тумблер, и «Ответы в клубе» (chatMessages). Нет поля в
    // профиле — считаем включённым (?? true ниже).
    // clubAll (решение Анны 15.11.2026): пуш о каждом сообщении в чате.
    // Выключен — приходят только сообщения Анны (если включён clubAnna).
    _Setting(
      key: 'clubAll',
      title: 'Все сообщения в чате',
      subtitle: 'Уведомление о каждом сообщении в чате клуба',
    ),
    _Setting(
      key: 'clubAnna',
      title: 'Сообщения Анны в чате',
      subtitle: 'Когда Анна пишет в чат клуба',
    ),
    _Setting(
      key: 'clubDigest',
      title: 'Вечерняя сводка чата',
      subtitle: 'Сколько новых сообщений за день',
    ),
    // Подписчики (19.12.2026, было «Друзья» F3): кто-то подписался на вас.
    // Ключ на сервере прежний — friends.
    _Setting(
      key: 'friends',
      title: 'Подписчики',
      subtitle: 'Когда кто-то подписывается на вас',
    ),
    // Серия (I5, 13.12.2026): вечером, только если серия идёт, а сегодня
    // чтение ещё не отмечено. Нет поля в профиле — включено.
    _Setting(
      key: 'streak',
      title: 'Серия',
      subtitle: 'Вечером, если серия идёт, а сегодня чтение ещё не отмечено',
    ),
    _Setting(
      key: 'reminders',
      title: 'Напоминания',
      subtitle: 'Мягкое напоминание записать цитату',
    ),
    // K0 (Apple 4.5.4): согласие на рекламные пуши. По умолчанию ВЫКЛ — сервер
    // шлёт пуши с целью покупки только тем, у кого offers == true.
    _Setting(
      key: 'offers',
      title: 'Предложения и акции',
      subtitle: 'Скидки и новые разборы. Можно выключить в любой момент',
      defaultValue: false,
    ),
  ];

  Future<void> _toggle(
    BuildContext context,
    WidgetRef ref,
    String key,
    bool value,
  ) async {
    try {
      await ref
          .read(profileProvider.notifier)
          .updatePushSettings({key: value});
    } catch (_) {
      if (!context.mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
        content: Text('Не удалось сохранить настройку'),
        backgroundColor: AppColors.error,
      ));
    }
  }

  Future<void> _enablePush(BuildContext context, WidgetRef ref) async {
    final granted =
        await ref.read(pushServiceProvider).requestPermissionAndRegister();
    if (!context.mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(
        granted
            ? 'Уведомления включены на этом устройстве'
            : 'Разрешение не выдано. Включите вручную: $_systemSettingsPath.',
      ),
    ));
  }

  /// Android, главный переключатель (17.10.2026).
  /// Включить → окно разрешения Android; если Android его уже не показывает
  /// (раньше отказали) — системные настройки уведомлений Читателя.
  /// Выключить → те же настройки: приложение само выключить не может.
  Future<void> _setMaster(BuildContext context, WidgetRef ref, bool on) async {
    final push = ref.read(pushServiceProvider);
    if (on) {
      final granted = await push.requestPermissionAndRegister();
      if (!granted) {
        if (!await push.androidNotificationsEnabled()) {
          await push.openSystemNotificationSettings();
        }
      }
    } else {
      await push.openSystemNotificationSettings();
    }
    ref.invalidate(_pushStatusProvider);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final profileAsync = ref.watch(profileProvider);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.background,
        elevation: 0,
        leading: IconButton(
          icon: const Icon(Icons.arrow_back, color: AppColors.textPrimary),
          onPressed: () => Navigator.of(context).maybePop(),
        ),
        title: Text('Уведомления', style: AppTypography.screenTitle),
      ),
      body: SafeArea(
        child: profileAsync.when(
          loading: () => const Center(
            child: CircularProgressIndicator(
              color: AppColors.terracotta,
              strokeWidth: 2.5,
            ),
          ),
          error: (_, __) => ErrorView(
            message: 'Не удалось загрузить настройки',
            onRetry: () => ref.read(profileProvider.notifier).load(),
          ),
          data: (profile) => _ResumeRefresh(
            child: _Body(
              profile: profile,
              permissionStatus:
                  ref.watch(_pushStatusProvider).asData?.value ?? 'unknown',
              onToggle: (key, value) => _toggle(context, ref, key, value),
              onEnablePush: () => _enablePush(context, ref),
              onMasterChanged: (on) => _setMaster(context, ref, on),
            ),
          ),
        ),
      ),
    );
  }
}

class _Setting {
  const _Setting({
    required this.key,
    required this.title,
    required this.subtitle,
    this.defaultValue = true,
  });
  final String key;
  final String title;
  final String subtitle;

  /// Значение, если поля нет в профиле. Сервисные — true, offers — false.
  final bool defaultValue;
}

/// Вернулись из системных настроек — перечитываем статус разрешения, чтобы
/// главный переключатель сразу показал правду (17.10.2026).
class _ResumeRefresh extends ConsumerStatefulWidget {
  const _ResumeRefresh({required this.child});
  final Widget child;

  @override
  ConsumerState<_ResumeRefresh> createState() => _ResumeRefreshState();
}

class _ResumeRefreshState extends ConsumerState<_ResumeRefresh> {
  late final AppLifecycleListener _listener;

  @override
  void initState() {
    super.initState();
    _listener = AppLifecycleListener(
      onResume: () => ref.invalidate(_pushStatusProvider),
    );
  }

  @override
  void dispose() {
    _listener.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

class _Body extends StatelessWidget {
  const _Body({
    required this.profile,
    required this.permissionStatus,
    required this.onToggle,
    required this.onEnablePush,
    required this.onMasterChanged,
  });
  final UserProfile profile;
  final String permissionStatus;
  final void Function(String key, bool value) onToggle;
  final VoidCallback onEnablePush;
  final void Function(bool on) onMasterChanged;

  bool get _isAndroid => defaultTargetPlatform == TargetPlatform.android;
  bool get _enabled =>
      permissionStatus == 'authorized' || permissionStatus == 'provisional';

  @override
  Widget build(BuildContext context) {
    // Android: виды уведомлений активны, только когда главный включён.
    final typesActive = !_isAndroid || _enabled;
    return ListView(
      padding: const EdgeInsets.all(AppSpacing.screenPadding),
      children: [
        if (_isAndroid) ...[
          Container(
            decoration: BoxDecoration(
              color: AppColors.cardBackground,
              borderRadius: BorderRadius.circular(AppSpacing.radiusCard),
              border: Border.all(color: AppColors.border),
            ),
            child: SwitchListTile.adaptive(
              value: _enabled,
              activeColor: AppColors.terracotta,
              title: Text('Уведомления', style: AppTypography.bodyMedium),
              subtitle: Text(
                _enabled ? 'Включены на этом телефоне' : 'Выключены',
                style: AppTypography.caption,
              ),
              onChanged: onMasterChanged,
            ),
          ),
          const SizedBox(height: 16),
        ],
        Container(
          decoration: BoxDecoration(
            color: AppColors.cardBackground,
            borderRadius: BorderRadius.circular(AppSpacing.radiusCard),
            border: Border.all(color: AppColors.border),
          ),
          child: Column(
            children: [
              for (var i = 0;
                  i < NotificationSettingsScreen._settings.length;
                  i++) ...[
                SwitchListTile.adaptive(
                  value:
                      profile.pushSettings[
                              NotificationSettingsScreen._settings[i].key] ??
                          NotificationSettingsScreen._settings[i].defaultValue,
                  activeColor: AppColors.terracotta,
                  title: Text(
                    NotificationSettingsScreen._settings[i].title,
                    style: AppTypography.body,
                  ),
                  subtitle: Text(
                    NotificationSettingsScreen._settings[i].subtitle,
                    style: AppTypography.caption,
                  ),
                  onChanged: typesActive
                      ? (v) => onToggle(
                            NotificationSettingsScreen._settings[i].key,
                            v,
                          )
                      : null,
                ),
                if (i != NotificationSettingsScreen._settings.length - 1)
                  const Divider(height: 1, indent: 16, endIndent: 16),
              ],
            ],
          ),
        ),
        // На Android всё решает главный переключатель сверху.
        if (!_isAndroid) _footer(),
      ],
    );
  }

  /// Футер по статусу разрешения (задача 6.1, умная кнопка):
  /// - разрешено → ничего (не выпячиваем);
  /// - отказано → подсказка вести в системные настройки (кнопка-запрос
  ///   бесполезна: iOS второй раз диалог не покажет, Android тоже);
  /// - не спрашивали / статус неизвестен → кнопка запроса + подсказка.
  Widget _footer() {
    if (permissionStatus == 'authorized' || permissionStatus == 'provisional') {
      return const SizedBox.shrink();
    }
    final denied = permissionStatus == 'denied';
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SizedBox(height: 20),
        Text(
          'Уведомления не приходят?',
          style: AppTypography.captionMedium
              .copyWith(color: AppColors.textSecondary),
        ),
        const SizedBox(height: 4),
        if (!denied)
          GestureDetector(
            onTap: onEnablePush,
            behavior: HitTestBehavior.opaque,
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              child: Text(
                'Запросить разрешение на этом устройстве',
                style: AppTypography.bodyMedium
                    .copyWith(color: AppColors.terracotta),
              ),
            ),
          ),
        Text(
          denied
              ? 'Разрешение выключено. Включите: $_systemSettingsPath.'
              : 'Либо включите вручную: $_systemSettingsPath.',
          style: AppTypography.caption,
        ),
      ],
    );
  }
}
