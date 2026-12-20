import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/constants/app_spacing.dart';
import '../../../core/network/network_error.dart';
import '../../../core/router/routes.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/book_cover_image.dart';
import '../../../shared/widgets/fit_or_scroll.dart';
import '../../../shared/widgets/report_sheet.dart';
import '../providers/shelf_provider.dart';
import '../services/shelf_service.dart';

/// Полка в профиле (G4, 13.12.2026, макет «Профиль с полкой»).
///
/// Сверху три кнопки «Читаю · N», «Прочитала · N», «Планирую · N», ниже
/// обложки сеткой по 4. Своя полка ([editable]): последняя клетка
/// «Добавить книгу», нажатие на книгу — шторка «Переложить на полку» /
/// «Убрать с полки». Чужая: нажатие на свою книгу участницы с фото — шторка
/// с жалобой (Apple 1.2 / Google UGC: жалоба на любой пользовательский
/// контент, блокировка автора — там же).
class ShelfSection extends ConsumerStatefulWidget {
  const ShelfSection({
    super.key,
    required this.items,
    required this.editable,
    this.ownerId,
    this.ownerName,
  });

  final List<ShelfItem> items;
  final bool editable;

  /// Для чужой полки: чья она (жалоба и блокировка).
  final String? ownerId;
  final String? ownerName;

  @override
  ConsumerState<ShelfSection> createState() => _ShelfSectionState();
}

class _ShelfSectionState extends ConsumerState<ShelfSection> {
  String _status = 'reading';

  @override
  Widget build(BuildContext context) {
    final items = widget.items;
    final current = items.where((i) => i.status == _status).toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          spacing: 6,
          runSpacing: 6,
          children: [
            for (final s in kShelfStatuses)
              _ShelfChip(
                label:
                    '${shelfStatusLabel(s)} · ${items.where((i) => i.status == s).length}',
                selected: s == _status,
                onTap: () => setState(() => _status = s),
              ),
          ],
        ),
        const SizedBox(height: 12),
        if (current.isEmpty && !widget.editable)
          Text(
            'На этой полке пока пусто',
            style: AppTypography.caption.copyWith(color: AppColors.textSecondary),
          )
        else
          LayoutBuilder(
            builder: (context, constraints) {
              const spacing = 10.0;
              final width = (constraints.maxWidth - spacing * 3) / 4;
              return Wrap(
                spacing: spacing,
                runSpacing: 12,
                children: [
                  for (final item in current)
                    SizedBox(
                      width: width,
                      child: _ShelfBookTile(
                        item: item,
                        onTap: () => _onTap(item),
                      ),
                    ),
                  if (widget.editable)
                    SizedBox(
                      width: width,
                      child: _AddTile(
                        onTap: () => context.push(
                          Routes.shelfAdd,
                          extra: _status,
                        ),
                      ),
                    ),
                ],
              );
            },
          ),
      ],
    );
  }

  Future<void> _onTap(ShelfItem item) async {
    if (widget.editable) {
      await showMyShelfItemSheet(context, ref, item);
    } else if (!item.isCatalogBook && widget.ownerId != null) {
      await _showOtherItemSheet(item);
    } else if (item.bookId != null) {
      context.push(Routes.book(item.bookId!));
    }
  }

  Future<void> _showOtherItemSheet(ShelfItem item) async {
    final action = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: AppColors.background,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (ctx) => SafeArea(
        child: SheetScroll(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(20, 16, 20, 12),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(item.title, style: AppTypography.serifSectionTitle),
                if (item.author.isNotEmpty) ...[
                  const SizedBox(height: 2),
                  Text(item.author, style: AppTypography.caption),
                ],
                const SizedBox(height: 12),
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(Icons.flag_outlined, color: AppColors.error),
                  title: Text(
                    'Пожаловаться',
                    style: AppTypography.bodyLarge.copyWith(color: AppColors.error),
                  ),
                  onTap: () => Navigator.of(ctx).pop('report'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    if (action != 'report' || !mounted) return;
    await showReportSheet(
      context,
      ref,
      targetType: 'profile',
      targetId: widget.ownerId!,
      authorId: widget.ownerId,
      authorName: widget.ownerName,
    );
  }
}

/// Шторка своей книги: переложить на другую полку или убрать с полки.
Future<void> showMyShelfItemSheet(
  BuildContext context,
  WidgetRef ref,
  ShelfItem item,
) async {
  final action = await showModalBottomSheet<String>(
    context: context,
    backgroundColor: AppColors.background,
    isScrollControlled: true,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
    ),
    builder: (ctx) => SafeArea(
      child: SheetScroll(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 12),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(item.title, style: AppTypography.serifSectionTitle),
              const SizedBox(height: 4),
              Text(
                'Переложить на полку',
                style: AppTypography.caption.copyWith(color: AppColors.textSecondary),
              ),
              const SizedBox(height: 10),
              for (final s in kShelfStatuses) ...[
                _SheetOption(
                  label: shelfStatusLabel(s),
                  mark: s == item.status ? 'сейчас' : null,
                  onTap: () => Navigator.of(ctx).pop(s),
                ),
                const SizedBox(height: 8),
              ],
              if (item.bookId != null)
                TextButton(
                  onPressed: () => Navigator.of(ctx).pop('open'),
                  child: Text(
                    'Открыть разбор',
                    style: AppTypography.bodyMedium.copyWith(color: AppColors.terracotta),
                  ),
                ),
              const SizedBox(height: 4),
              FilledButton(
                style: FilledButton.styleFrom(
                  backgroundColor: AppColors.error.withOpacity(0.1),
                  foregroundColor: AppColors.error,
                  minimumSize: const Size.fromHeight(46),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(AppSpacing.radiusButton),
                  ),
                ),
                onPressed: () => Navigator.of(ctx).pop('remove'),
                child: Text(
                  'Убрать с полки',
                  style: AppTypography.button.copyWith(color: AppColors.error),
                ),
              ),
              TextButton(
                onPressed: () => Navigator.of(ctx).pop(),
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
  if (action == null || !context.mounted) return;
  if (action == 'open') {
    context.push(Routes.book(item.bookId!));
    return;
  }
  final notifier = ref.read(shelfProvider.notifier);
  try {
    if (action == 'remove') {
      await notifier.remove(item.id);
    } else if (action != item.status) {
      await notifier.setStatus(item.id, action);
    }
  } catch (e) {
    if (!context.mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(userMessageFor(e, fallback: 'Не удалось изменить полку')),
      backgroundColor: AppColors.error,
    ));
  }
}

class _SheetOption extends StatelessWidget {
  const _SheetOption({required this.label, required this.onTap, this.mark});

  final String label;
  final String? mark;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: AppColors.cardBackground,
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Container(
          constraints: const BoxConstraints(minHeight: 48),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: AppColors.border),
          ),
          child: Row(
            children: [
              Expanded(child: Text(label, style: AppTypography.bodyLarge)),
              if (mark != null)
                Text(
                  mark!,
                  style: AppTypography.captionMedium.copyWith(color: AppColors.success),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ShelfChip extends StatelessWidget {
  const _ShelfChip({
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: selected ? AppColors.terracotta : AppColors.cardBackground,
      borderRadius: BorderRadius.circular(17),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(17),
        child: Container(
          constraints: const BoxConstraints(minHeight: 34),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(17),
            border: Border.all(
              color: selected ? AppColors.terracotta : AppColors.border,
            ),
          ),
          child: Text(
            label,
            style: AppTypography.smallMedium.copyWith(
              color: selected ? Colors.white : AppColors.textPrimary,
              fontWeight: FontWeight.w600,
            ),
          ),
        ),
      ),
    );
  }
}

class _ShelfBookTile extends StatelessWidget {
  const _ShelfBookTile({required this.item, required this.onTap});

  final ShelfItem item;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: '${item.title}, ${shelfStatusLabel(item.status)}',
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(8),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            AspectRatio(aspectRatio: 2 / 3, child: ShelfCover(item: item)),
            const SizedBox(height: 5),
            Text(
              item.author.isNotEmpty ? item.author : item.title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: AppTypography.micro.copyWith(color: AppColors.textSecondary),
            ),
          ],
        ),
      ),
    );
  }
}

/// Обложка книги на полке: разбор — обложка каталога, своя книга — фото или
/// плашка с названием.
class ShelfCover extends StatelessWidget {
  const ShelfCover({super.key, required this.item});

  final ShelfItem item;

  @override
  Widget build(BuildContext context) {
    final cover = item.cover;
    if (cover != null) {
      return BookCoverImage(
        imageUrl: cover.imageUrl,
        gradientColors: cover.gradientColors,
        label: cover.label,
        borderRadius: 8,
      );
    }
    final fallback = _TitleCover(title: item.title);
    final photo = item.photoUrl;
    if (photo == null) return fallback;
    return ClipRRect(
      borderRadius: BorderRadius.circular(8),
      child: CachedNetworkImage(
        imageUrl: photo,
        fit: BoxFit.cover,
        placeholder: (_, __) => Container(color: AppColors.surfaceMedium),
        errorWidget: (_, __, ___) => fallback,
      ),
    );
  }
}

class _TitleCover extends StatelessWidget {
  const _TitleCover({required this.title});

  final String title;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: AppColors.textTertiary,
        borderRadius: BorderRadius.circular(8),
      ),
      padding: const EdgeInsets.all(6),
      alignment: Alignment.bottomLeft,
      child: Text(
        title,
        maxLines: 4,
        overflow: TextOverflow.ellipsis,
        style: AppTypography.serifBookTitle.copyWith(
          color: Colors.white,
          fontSize: 11,
          height: 1.15,
        ),
      ),
    );
  }
}

class _AddTile extends StatelessWidget {
  const _AddTile({required this.onTap});

  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: AspectRatio(
        aspectRatio: 2 / 3,
        child: Container(
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(8),
            border: Border.all(color: AppColors.textTertiary, width: 1.5),
          ),
          padding: const EdgeInsets.all(4),
          child: FittedBox(
            fit: BoxFit.scaleDown,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.add, color: AppColors.terracotta, size: 22),
                const SizedBox(height: 4),
                Text(
                  'Добавить\nкнигу',
                  textAlign: TextAlign.center,
                  style: AppTypography.micro.copyWith(
                    color: AppColors.terracotta,
                    fontWeight: FontWeight.w600,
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

/// Заголовок раздела с отступом — для профилей.
class ShelfLoading extends StatelessWidget {
  const ShelfLoading({super.key});

  @override
  Widget build(BuildContext context) {
    return const Padding(
      padding: EdgeInsets.symmetric(vertical: AppSpacing.screenPadding),
      child: Center(
        child: CircularProgressIndicator(
          color: AppColors.terracotta,
          strokeWidth: 2.5,
        ),
      ),
    );
  }
}
