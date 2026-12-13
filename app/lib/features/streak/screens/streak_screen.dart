import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import '../../../core/constants/app_spacing.dart';
import '../../../core/network/network_error.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/utils/plural.dart';
import '../../../shared/widgets/fit_or_scroll.dart';
import '../providers/streak_provider.dart';
import '../services/streak_service.dart';

/// Экран серии (UPDATES-PLAN I6/I7, 13.12.2026; макеты «Серия» и «Начните
/// серию»).
///
/// День засчитывают фото книги (одно в день, новое заменяет прежнее) или
/// «Сегодня читала», страницы по желанию (Анна 13.12: чтобы в серии могли
/// участвовать все, и без подписки). Сверху число дней подряд, лучшая серия
/// и заморозки, ниже — отметка за сегодня и календарь за 30 дней. При первом
/// засчитанном за день — поздравление «N-й день», особое на 7, 30 и 100.
/// Фото дня до ленты (R4.5) видит только сама участница.
class StreakScreen extends ConsumerStatefulWidget {
  const StreakScreen({super.key});

  @override
  ConsumerState<StreakScreen> createState() => _StreakScreenState();
}

class _StreakScreenState extends ConsumerState<StreakScreen> {
  final _picker = ImagePicker();
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    Future.microtask(() => ref.read(streakProvider.notifier).load());
  }

  void _snack(String text, {bool error = false}) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(text),
      backgroundColor: error ? AppColors.error : null,
    ));
  }

  Future<void> _afterMark(StreakMarkResult r) async {
    final n = r.streak?.current ?? ref.read(streakProvider).current;
    if (!mounted) return;
    if (r.newlyCounted && n > 0) {
      await showStreakCongrats(context, n, freezeEarned: r.freezeEarned);
    } else {
      _snack('Сохранено');
    }
  }

  Future<void> _takePhoto() async {
    final source = await showModalBottomSheet<ImageSource>(
      context: context,
      backgroundColor: AppColors.background,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (ctx) => SafeArea(
        child: SheetScroll(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const SizedBox(height: 8),
              ListTile(
                leading: const Icon(Icons.photo_camera_outlined,
                    color: AppColors.terracotta),
                title: Text('Сделать фото', style: AppTypography.body),
                onTap: () => Navigator.of(ctx).pop(ImageSource.camera),
              ),
              ListTile(
                leading: const Icon(Icons.photo_library_outlined,
                    color: AppColors.terracotta),
                title: Text('Выбрать из галереи', style: AppTypography.body),
                onTap: () => Navigator.of(ctx).pop(ImageSource.gallery),
              ),
              const SizedBox(height: 8),
            ],
          ),
        ),
      ),
    );
    if (source == null || !mounted) return;
    XFile? picked;
    try {
      picked = await _picker.pickImage(
        source: source,
        maxWidth: 1400,
        maxHeight: 1400,
        imageQuality: 85,
      );
    } catch (_) {
      if (mounted) _snack('Не удалось открыть фото', error: true);
      return;
    }
    if (picked == null || !mounted) return;
    setState(() => _busy = true);
    try {
      final r = await ref.read(streakProvider.notifier).uploadPhoto(picked.path);
      await _afterMark(r);
    } catch (e) {
      if (mounted) {
        _snack(userMessageFor(e, fallback: 'Не удалось загрузить фото'), error: true);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _markRead() async {
    final pages = await showModalBottomSheet<int>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.background,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (ctx) => const _ReadSheet(),
    );
    if (pages == null || !mounted) return;
    setState(() => _busy = true);
    try {
      final r = await ref
          .read(streakProvider.notifier)
          .markRead(pages: pages > 0 ? pages : null);
      await _afterMark(r);
    } catch (e) {
      if (mounted) {
        _snack(userMessageFor(e, fallback: 'Не удалось отметить день'), error: true);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final st = ref.watch(streakProvider);
    final info = st.info;
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.background,
        elevation: 0,
        title: Text('Серия', style: AppTypography.screenTitle),
      ),
      body: info == null
          ? (st.failed
              ? _LoadError(onRetry: () => ref.read(streakProvider.notifier).load())
              : const Center(
                  child: CircularProgressIndicator(color: AppColors.terracotta),
                ))
          : RefreshIndicator(
              color: AppColors.terracotta,
              onRefresh: () => ref.read(streakProvider.notifier).load(),
              child: ListView(
                padding: const EdgeInsets.all(AppSpacing.screenPadding),
                children: [
                  _StreakHero(info: info),
                  const SizedBox(height: 16),
                  if (info.current == 0 && !info.todayCounted) ...[
                    const _StartCard(),
                    const SizedBox(height: 16),
                  ],
                  _TodayCard(
                    info: info,
                    busy: _busy,
                    onPhoto: _takePhoto,
                    onRead: _markRead,
                  ),
                  const SizedBox(height: 24),
                  Text('Последние 30 дней', style: AppTypography.sectionHeader),
                  const SizedBox(height: 12),
                  _Calendar(days: info.days, today: info.today),
                  const SizedBox(height: 12),
                  const _Legend(),
                  const SizedBox(height: 24),
                ],
              ),
            ),
    );
  }
}

class _StreakHero extends StatelessWidget {
  const _StreakHero({required this.info});

  final StreakInfo info;

  @override
  Widget build(BuildContext context) {
    final n = info.current;
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: AppColors.cardBackground,
        borderRadius: BorderRadius.circular(AppSpacing.radiusCard),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(
                Icons.local_fire_department,
                size: 44,
                color: n > 0 ? AppColors.terracotta : AppColors.textTertiary,
              ),
              const SizedBox(width: 6),
              Flexible(
                child: Text(
                  '$n',
                  style: AppTypography.serifHeadline.copyWith(fontSize: 48),
                ),
              ),
            ],
          ),
          Text(
            plural(n, 'день подряд', 'дня подряд', 'дней подряд'),
            style: AppTypography.bodyLarge.copyWith(color: AppColors.textSecondary),
            textAlign: TextAlign.center,
          ),
          const SizedBox(height: 16),
          Wrap(
            alignment: WrapAlignment.center,
            spacing: 20,
            runSpacing: 8,
            children: [
              Text(
                'Лучшая: ${info.best} ${plural(info.best, 'день', 'дня', 'дней')}',
                style: AppTypography.caption,
              ),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  for (var i = 0; i < info.freezesMax; i++)
                    Padding(
                      padding: const EdgeInsets.only(right: 2),
                      child: Icon(
                        Icons.ac_unit,
                        size: 18,
                        color: i < info.freezes
                            ? const Color(0xFF3B82C4)
                            : AppColors.coldGray,
                      ),
                    ),
                  const SizedBox(width: 4),
                  Text(
                    'Заморозки: ${info.freezes} из ${info.freezesMax}',
                    style: AppTypography.caption,
                  ),
                ],
              ),
            ],
          ),
          const SizedBox(height: 10),
          Text(
            'За каждые 7 дней подряд даётся заморозка: она сама закроет '
            'пропущенный день, и серия не прервётся. Копится не больше двух.',
            style: AppTypography.small.copyWith(color: AppColors.textMetadata),
            textAlign: TextAlign.center,
          ),
        ],
      ),
    );
  }
}

class _StartCard extends StatelessWidget {
  const _StartCard();

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.beige,
        borderRadius: BorderRadius.circular(AppSpacing.radiusCard),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Начните серию', style: AppTypography.serifSectionTitle),
          const SizedBox(height: 8),
          Text(
            'Каждый день отмечайте чтение: сфотографируйте книгу, которую '
            'читаете, или нажмите «Сегодня читала». Подойдёт любая книга, '
            'бумажная или электронная. Каждый день подряд прибавляет к серии.',
            style: AppTypography.body.copyWith(height: 1.45),
          ),
        ],
      ),
    );
  }
}

class _TodayCard extends StatelessWidget {
  const _TodayCard({
    required this.info,
    required this.busy,
    required this.onPhoto,
    required this.onRead,
  });

  final StreakInfo info;
  final bool busy;
  final VoidCallback onPhoto;
  final VoidCallback onRead;

  @override
  Widget build(BuildContext context) {
    final counted = info.todayCounted;
    final photo = info.todayPhotoUrl;
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.cardBackground,
        borderRadius: BorderRadius.circular(AppSpacing.radiusCard),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Icon(
                counted ? Icons.check_circle : Icons.radio_button_unchecked,
                color: counted ? AppColors.success : AppColors.textTertiary,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  counted ? 'Сегодня отмечено' : 'Сегодня ещё не отмечено',
                  style: AppTypography.bodyLargeMedium,
                ),
              ),
            ],
          ),
          if (counted && info.todayReadPages > 0) ...[
            const SizedBox(height: 4),
            Text(
              'Прочитано: ${info.todayReadPages} '
              '${plural(info.todayReadPages, 'страница', 'страницы', 'страниц')}',
              style: AppTypography.caption,
            ),
          ],
          if (photo != null) ...[
            const SizedBox(height: 12),
            ClipRRect(
              borderRadius: BorderRadius.circular(12),
              child: AspectRatio(
                aspectRatio: 4 / 3,
                child: CachedNetworkImage(
                  imageUrl: photo,
                  fit: BoxFit.cover,
                  placeholder: (_, __) => Container(color: AppColors.surfaceMedium),
                  errorWidget: (_, __, ___) => Container(color: AppColors.surfaceMedium),
                ),
              ),
            ),
            const SizedBox(height: 6),
            Text(
              'Фото дня видите только вы',
              style: AppTypography.small.copyWith(color: AppColors.textMetadata),
            ),
          ],
          const SizedBox(height: 14),
          if (busy)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 8),
              child: Center(
                child: CircularProgressIndicator(color: AppColors.terracotta),
              ),
            )
          else ...[
            FilledButton.icon(
              style: FilledButton.styleFrom(
                backgroundColor: AppColors.terracotta,
                minimumSize: const Size.fromHeight(48),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(AppSpacing.radiusButton),
                ),
              ),
              onPressed: onPhoto,
              icon: const Icon(Icons.photo_camera_outlined),
              label: Text(photo == null ? 'Сфотографировать книгу' : 'Заменить фото'),
            ),
            if (!counted) ...[
              const SizedBox(height: 10),
              OutlinedButton(
                style: OutlinedButton.styleFrom(
                  foregroundColor: AppColors.terracotta,
                  side: const BorderSide(color: AppColors.terracotta),
                  minimumSize: const Size.fromHeight(48),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(AppSpacing.radiusButton),
                  ),
                ),
                onPressed: onRead,
                child: const Text('Сегодня читала'),
              ),
            ],
          ],
        ],
      ),
    );
  }
}

/// Календарь за 30 дней: 7 в ряд, от старых к новым.
class _Calendar extends StatelessWidget {
  const _Calendar({required this.days, required this.today});

  final List<StreakDay> days;
  final String today;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        const spacing = 8.0;
        final size = ((constraints.maxWidth - spacing * 6) / 7).clamp(28.0, 48.0).toDouble();
        return Wrap(
          spacing: spacing,
          runSpacing: spacing,
          children: [
            for (final d in days)
              _DayDot(day: d, isToday: d.date == today, size: size),
          ],
        );
      },
    );
  }
}

class _DayDot extends StatelessWidget {
  const _DayDot({required this.day, required this.isToday, required this.size});

  final StreakDay day;
  final bool isToday;
  final double size;

  @override
  Widget build(BuildContext context) {
    final dayNum = int.tryParse(day.date.length >= 10 ? day.date.substring(8, 10) : '') ?? 0;
    final Color bg;
    final Color fg;
    if (day.counted) {
      bg = AppColors.terracotta;
      fg = Colors.white;
    } else if (day.freezeUsed) {
      bg = const Color(0xFFDCEBF7);
      fg = const Color(0xFF3B82C4);
    } else {
      bg = AppColors.surfaceMedium;
      fg = AppColors.textSecondary;
    }
    final label = day.counted
        ? 'отмечено'
        : day.freezeUsed
            ? 'заморозка'
            : 'не отмечено';
    return Semantics(
      label: '$dayNum число, $label',
      child: Container(
        width: size,
        height: size,
        decoration: BoxDecoration(
          color: bg,
          shape: BoxShape.circle,
          border: isToday
              ? Border.all(color: AppColors.brandBlack, width: 2)
              : null,
        ),
        alignment: Alignment.center,
        child: day.freezeUsed && !day.counted
            ? Icon(Icons.ac_unit, size: size * 0.45, color: fg)
            : FittedBox(
                fit: BoxFit.scaleDown,
                child: Padding(
                  padding: const EdgeInsets.all(4),
                  child: Text(
                    '$dayNum',
                    style: AppTypography.smallMedium.copyWith(color: fg),
                  ),
                ),
              ),
      ),
    );
  }
}

class _Legend extends StatelessWidget {
  const _Legend();

  Widget _item(Color color, String text) => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 12,
            height: 12,
            decoration: BoxDecoration(color: color, shape: BoxShape.circle),
          ),
          const SizedBox(width: 6),
          Text(text, style: AppTypography.small),
        ],
      );

  @override
  Widget build(BuildContext context) {
    return Wrap(
      spacing: 16,
      runSpacing: 6,
      children: [
        _item(AppColors.terracotta, 'отмечено'),
        _item(const Color(0xFFDCEBF7), 'заморозка'),
        _item(AppColors.surfaceMedium, 'пропуск'),
      ],
    );
  }
}

class _LoadError extends StatelessWidget {
  const _LoadError({required this.onRetry});

  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return FitOrScroll(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.screenPadding),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Text(
              'Не удалось загрузить серию',
              style: AppTypography.bodyLarge,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 12),
            TextButton(
              onPressed: onRetry,
              child: Text(
                'Повторить',
                style: AppTypography.bodyMedium.copyWith(color: AppColors.terracotta),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// «Сегодня читала»: страницы по желанию. Возвращает число страниц (0 — без).
class _ReadSheet extends StatefulWidget {
  const _ReadSheet();

  @override
  State<_ReadSheet> createState() => _ReadSheetState();
}

class _ReadSheetState extends State<_ReadSheet> {
  final _pages = TextEditingController();

  @override
  void dispose() {
    _pages.dispose();
    super.dispose();
  }

  void _submit() {
    final n = int.tryParse(_pages.text.trim()) ?? 0;
    Navigator.of(context).pop(n.clamp(0, 2000).toInt());
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: SafeArea(
        child: SheetScroll(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(20, 16, 20, 12),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('Сегодня читала', style: AppTypography.serifSectionTitle),
                const SizedBox(height: 6),
                Text(
                  'Сколько страниц, можно не указывать',
                  style: AppTypography.caption.copyWith(color: AppColors.textSecondary),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _pages,
                  keyboardType: TextInputType.number,
                  inputFormatters: [
                    FilteringTextInputFormatter.digitsOnly,
                    LengthLimitingTextInputFormatter(4),
                  ],
                  style: AppTypography.inputText,
                  decoration: InputDecoration(
                    hintText: 'Например, 20',
                    hintStyle: AppTypography.inputPlaceholder,
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(AppSpacing.radiusInput),
                    ),
                  ),
                  onSubmitted: (_) => _submit(),
                ),
                const SizedBox(height: 14),
                FilledButton(
                  style: FilledButton.styleFrom(
                    backgroundColor: AppColors.terracotta,
                    minimumSize: const Size.fromHeight(48),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(AppSpacing.radiusButton),
                    ),
                  ),
                  onPressed: _submit,
                  child: const Text('Отметить день'),
                ),
                TextButton(
                  onPressed: () => Navigator.of(context).pop(),
                  child: Text(
                    'Отмена',
                    style: AppTypography.bodyMedium.copyWith(color: AppColors.textSecondary),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Поздравление при первом засчитанном за день: «N-й день», на 7, 30 и 100 —
/// особые слова; если за 7 дней подряд выдана заморозка — строка о ней.
Future<void> showStreakCongrats(
  BuildContext context,
  int n, {
  bool freezeEarned = false,
}) {
  final milestone = n == 7 || n == 30 || n == 100;
  return showDialog<void>(
    context: context,
    builder: (ctx) => AlertDialog(
      backgroundColor: AppColors.background,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.local_fire_department, size: 56, color: AppColors.terracotta),
            const SizedBox(height: 8),
            Text(
              '$n-й день',
              style: AppTypography.serifHeadline.copyWith(fontSize: 32),
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 8),
            Text(
              milestone
                  ? 'Поздравляем! $n ${plural(n, 'день', 'дня', 'дней')} подряд с книгой.'
                  : n == 1
                      ? 'Серия началась. Отметьте чтение и завтра.'
                      : 'Серия продолжается. До завтра!',
              style: AppTypography.bodyLarge,
              textAlign: TextAlign.center,
            ),
            if (freezeEarned) ...[
              const SizedBox(height: 10),
              Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  const Icon(Icons.ac_unit, size: 18, color: Color(0xFF3B82C4)),
                  const SizedBox(width: 6),
                  Flexible(
                    child: Text(
                      'Вы получили заморозку на пропущенный день',
                      style: AppTypography.caption,
                      textAlign: TextAlign.center,
                    ),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(ctx).pop(),
          child: Text(
            'Хорошо',
            style: AppTypography.bodyMedium.copyWith(color: AppColors.terracotta),
          ),
        ),
      ],
    ),
  );
}
