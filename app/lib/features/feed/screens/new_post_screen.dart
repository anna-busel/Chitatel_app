import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/constants/app_spacing.dart';
import '../../../core/network/network_error.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/app_button.dart';
import '../../../shared/widgets/community_rules_sheet.dart';
import '../../club/services/club_api_service.dart';
import '../../shelf/providers/shelf_provider.dart';
import '../../shelf/services/shelf_service.dart';
import '../../streak/providers/streak_provider.dart';
import '../../streak/services/streak_service.dart';
import '../services/feed_service.dart';

/// Итог экрана нового фото: пост (из ленты) или отметка серии (фото дня).
class NewPostResult {
  const NewPostResult({this.post, this.streak});
  final FeedPost? post;
  final StreakMarkResult? streak;

  bool get newlyCounted => streak?.newlyCounted ?? false;
}

/// Новое фото в ленту (UPDATES-PLAN H2/H5, 18.12.2026): снимок, подпись до
/// 500 знаков и книга с полки (по желанию). [forStreak] — фото дня с экрана
/// серии: то же фото уходит в ленту и засчитывает день (I7 + H7).
///
/// Фото видят все зарегистрированные участницы приложения, поэтому экран
/// открывается только после правил сообщества (feed_actions.openNewPost).
class NewPostScreen extends ConsumerStatefulWidget {
  const NewPostScreen({super.key, required this.imagePath, this.forStreak = false});

  final String imagePath;
  final bool forStreak;

  @override
  ConsumerState<NewPostScreen> createState() => _NewPostScreenState();
}

class _NewPostScreenState extends ConsumerState<NewPostScreen> {
  final _caption = TextEditingController();
  ShelfItem? _book;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      if (!ref.read(shelfProvider).loaded) ref.read(shelfProvider.notifier).load();
    });
  }

  @override
  void dispose() {
    _caption.dispose();
    super.dispose();
  }

  String? _serverMessage(Object e) {
    if (e is DioException) {
      final data = e.response?.data;
      if (data is Map && data['error'] is Map) {
        final m = (data['error'] as Map)['message'];
        if (m is String && m.isNotEmpty) return m;
      }
    }
    return null;
  }

  Future<NewPostResult> _send(PreparedPhoto photo) async {
    if (widget.forStreak) {
      final r = await ref
          .read(streakProvider.notifier)
          .uploadPhoto(photo, caption: _caption.text);
      return NewPostResult(streak: r);
    }
    final book = _book;
    final r = await ref.read(feedServiceProvider).publish(
          photo,
          caption: _caption.text,
          bookId: book != null && book.isCatalogBook ? book.bookId : null,
          shelfItemId: book != null && !book.isCatalogBook ? book.id : null,
        );
    if (r.newlyCounted) {
      // Фото засчитало день серии — огонёк на Главной обновится.
      ref.read(streakProvider.notifier).load();
    }
    return NewPostResult(
      post: r.post,
      streak: StreakMarkResult(
        newlyCounted: r.newlyCounted,
        freezeEarned: r.freezeEarned,
        streak: null,
      ),
    );
  }

  Future<void> _publish() async {
    if (_busy) return;
    FocusScope.of(context).unfocus();
    setState(() => _busy = true);
    try {
      final photo = await preparePhoto(widget.imagePath);
      NewPostResult result;
      try {
        result = await _send(photo);
      } catch (e) {
        // Правила сообщества сброшены на сервере — показать и повторить.
        if (ClubApiService.errorCodeFromException(e) == 'UGC_RULES_REQUIRED' &&
            mounted &&
            await ensureCommunityRulesAccepted(context, ref, force: true)) {
          result = await _send(photo);
        } else {
          rethrow;
        }
      }
      if (mounted) Navigator.of(context).pop(result);
    } catch (e) {
      if (!mounted) return;
      final code = ClubApiService.errorCodeFromException(e);
      final msg = (code == 'FEED_DAILY_LIMIT' || code == 'FORBIDDEN')
          ? (_serverMessage(e) ?? 'Сейчас опубликовать фото нельзя')
          : userMessageFor(e, fallback: 'Не удалось опубликовать фото. Попробуйте ещё раз');
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(msg),
        backgroundColor: AppColors.error,
      ));
      setState(() => _busy = false);
    }
  }

  /// Книги с полки: «Читаю», потом «Прочитала», потом «Планирую».
  List<ShelfItem> _books(List<ShelfItem> items) {
    const order = {'reading': 0, 'read': 1, 'planned': 2};
    final list = items.where((i) => i.title.trim().isNotEmpty).toList()
      ..sort((a, b) => (order[a.status] ?? 3).compareTo(order[b.status] ?? 3));
    return list.take(30).toList();
  }

  /// Выбор книги — как фильтры в каталоге и статусы полки: винный выбранный,
  /// белый с рамкой невыбранный, без галочки.
  Widget _bookChip({
    required Widget label,
    required bool selected,
    required VoidCallback onSelected,
  }) {
    return ChoiceChip(
      label: label,
      selected: selected,
      onSelected: (_) => onSelected(),
      showCheckmark: false,
      selectedColor: AppColors.terracotta,
      backgroundColor: AppColors.cardBackground,
      side: BorderSide(
        color: selected ? AppColors.terracotta : AppColors.border,
      ),
      labelStyle: AppTypography.bodyMedium.copyWith(
        color: selected ? Colors.white : AppColors.textPrimary,
      ),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppSpacing.radiusChip),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final shelf = ref.watch(shelfProvider);
    final books = _books(shelf.items);
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.background,
        elevation: 0,
        leading: IconButton(
          tooltip: 'Закрыть',
          icon: const Icon(Icons.close),
          onPressed: _busy ? null : () => Navigator.of(context).pop(),
        ),
        title: Text(widget.forStreak ? 'Фото дня' : 'Новое фото',
            style: AppTypography.screenTitle),
      ),
      body: SafeArea(
        top: false,
        child: Column(
          children: [
            Expanded(
              child: ListView(
                keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                padding: const EdgeInsets.all(AppSpacing.screenPadding),
                children: [
                  ClipRRect(
                    borderRadius: BorderRadius.circular(14),
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxHeight: 380),
                      child: Container(
                        color: AppColors.surfaceMedium,
                        alignment: Alignment.center,
                        child: Image.file(File(widget.imagePath), fit: BoxFit.contain),
                      ),
                    ),
                  ),
                  const SizedBox(height: 16),
                  TextField(
                    controller: _caption,
                    maxLength: 500,
                    minLines: 2,
                    maxLines: 6,
                    textCapitalization: TextCapitalization.sentences,
                    style: AppTypography.inputText,
                    decoration: InputDecoration(
                      hintText: 'Подпись (необязательно)',
                      hintStyle: AppTypography.inputPlaceholder,
                      filled: true,
                      fillColor: AppColors.cardBackground,
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide: const BorderSide(color: AppColors.border),
                      ),
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide: const BorderSide(color: AppColors.border),
                      ),
                      focusedBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide: const BorderSide(color: AppColors.terracotta),
                      ),
                    ),
                  ),
                  if (!widget.forStreak && books.isNotEmpty) ...[
                    const SizedBox(height: 8),
                    Text('Книга', style: AppTypography.bodyLargeMedium),
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        _bookChip(
                          label: const Text('Без книги'),
                          selected: _book == null,
                          onSelected: () => setState(() => _book = null),
                        ),
                        for (final b in books)
                          _bookChip(
                            label: ConstrainedBox(
                              constraints: const BoxConstraints(maxWidth: 220),
                              child: Text(b.title, overflow: TextOverflow.ellipsis),
                            ),
                            selected: _book?.id == b.id,
                            onSelected: () => setState(() => _book = b),
                          ),
                      ],
                    ),
                  ],
                  const SizedBox(height: 16),
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Icon(Icons.public, size: 18, color: AppColors.textMetadata),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          widget.forStreak
                              ? 'Фото засчитает день серии и появится в ленте на Главной. Его увидят все участницы приложения'
                              : 'Фото появится в ленте на Главной, его увидят все участницы приложения. Оно же засчитает день серии',
                          style: AppTypography.caption.copyWith(color: AppColors.textMetadata),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(
                AppSpacing.screenPadding, 8, AppSpacing.screenPadding, 12),
              child: AppButton(
                text: 'Опубликовать',
                isLoading: _busy,
                onPressed: _busy ? null : _publish,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
