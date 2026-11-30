import 'package:flutter/material.dart';
import '../../../core/constants/app_spacing.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../models/quote.dart';

/// Карточка цитаты в ленте дневника (4.24).
///
/// Показывает текст, автора/книгу, дату и статус ИИ-разбора:
///   ready   → «Анализ от Анны →» (тап открывает экран 4.25)
///   pending → «Анализируем…»
///   failed  → «Анализ не удался, повторить» (тап на экран 4.25 с повтором)
///   skipped → ничего (ИИ выключен)
///
/// ⚠️ 24.07.2026 — акцент строки разбора переведён с фиолетового
/// (AppColors.purple) на брендовый винный (AppColors.terracotta).
class QuoteCard extends StatelessWidget {
  const QuoteCard({
    super.key,
    required this.quote,
    this.onTapAnalysis,
    this.onDelete,
    this.onTogglePublic,
  });

  final QuoteModel quote;
  final VoidCallback? onTapAnalysis;
  final VoidCallback? onDelete;

  /// «Показывать в профиле» (F4). Если null — переключателя нет.
  final Future<void> Function(bool isPublic)? onTogglePublic;

  String _formatDate(DateTime date) {
    const months = [
      'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
      'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
    ];
    final d = date.toLocal();
    return '${d.day} ${months[d.month - 1]}';
  }

  String get _source {
    final parts = <String>[];
    if ((quote.author ?? '').isNotEmpty) parts.add(quote.author!);
    if ((quote.bookTitle ?? '').isNotEmpty) parts.add('«${quote.bookTitle}»');
    return parts.join(' · ');
  }

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(bottom: AppSpacing.cardGapLarge),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.cardBackground,
        borderRadius: BorderRadius.circular(AppSpacing.radiusCard),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Text(quote.text, style: AppTypography.serifQuote),
              ),
              if (onDelete != null)
                GestureDetector(
                  onTap: onDelete,
                  behavior: HitTestBehavior.opaque,
                  child: const SizedBox(
                    width: AppSpacing.minTapTarget,
                    height: AppSpacing.minTapTarget,
                    child: Icon(
                      Icons.delete_outline,
                      size: 20,
                      color: AppColors.textMetadata,
                    ),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              if (_source.isNotEmpty)
                Expanded(
                  child: Text(
                    _source,
                    style: AppTypography.small,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                )
              else
                const Spacer(),
              Text(_formatDate(quote.createdAt), style: AppTypography.micro),
            ],
          ),
          if (quote.aiStatus != 'skipped') ...[
            const SizedBox(height: 12),
            const Divider(height: 1, color: AppColors.border),
            const SizedBox(height: 12),
            _AiStatusRow(quote: quote, onTapAnalysis: onTapAnalysis),
          ],
          if (onTogglePublic != null) ...[
            const SizedBox(height: 8),
            _PublicToggle(
              key: ValueKey('public-${quote.id}'),
              initial: quote.isPublic,
              onChanged: onTogglePublic!,
            ),
          ],
        ],
      ),
    );
  }
}

/// «Показывать в профиле»: переключается сразу, при ошибке сервера
/// возвращается назад.
class _PublicToggle extends StatefulWidget {
  const _PublicToggle({
    super.key,
    required this.initial,
    required this.onChanged,
  });

  final bool initial;
  final Future<void> Function(bool isPublic) onChanged;

  @override
  State<_PublicToggle> createState() => _PublicToggleState();
}

class _PublicToggleState extends State<_PublicToggle> {
  late bool _value = widget.initial;
  bool _busy = false;

  Future<void> _set(bool v) async {
    if (_busy) return;
    setState(() {
      _value = v;
      _busy = true;
    });
    try {
      await widget.onChanged(v);
    } catch (_) {
      if (!mounted) return;
      setState(() => _value = !v);
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
        content: Text('Не удалось изменить. Попробуйте ещё раз'),
        backgroundColor: AppColors.error,
      ));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        const Icon(
          Icons.person_outline,
          size: 16,
          color: AppColors.textMetadata,
        ),
        const SizedBox(width: 6),
        Expanded(
          child: Text('Показывать в профиле', style: AppTypography.small),
        ),
        Switch.adaptive(
          value: _value,
          activeColor: AppColors.terracotta,
          onChanged: _busy ? null : _set,
        ),
      ],
    );
  }
}

class _AiStatusRow extends StatelessWidget {
  const _AiStatusRow({required this.quote, this.onTapAnalysis});

  final QuoteModel quote;
  final VoidCallback? onTapAnalysis;

  @override
  Widget build(BuildContext context) {
    if (quote.isAnalyzing) {
      return Row(
        children: [
          const SizedBox(
            width: 14,
            height: 14,
            child: CircularProgressIndicator(
              strokeWidth: 2,
              color: AppColors.terracotta,
            ),
          ),
          const SizedBox(width: 8),
          Text(
            'Анализируем…',
            style: AppTypography.captionMedium
                .copyWith(color: AppColors.terracotta),
          ),
        ],
      );
    }

    if (quote.isFailed) {
      // Тап ведёт на экран анализа, где есть кнопка повтора (6.5). Раньше здесь
      // был мёртвый текст без действия.
      return GestureDetector(
        onTap: onTapAnalysis,
        behavior: HitTestBehavior.opaque,
        child: Row(
          children: [
            const Icon(Icons.refresh, size: 16, color: AppColors.terracotta),
            const SizedBox(width: 8),
            Text(
              'Анализ не удался, повторить',
              style: AppTypography.bodyMedium
                  .copyWith(color: AppColors.terracotta),
            ),
          ],
        ),
      );
    }

    if (quote.hasAnalysis) {
      return GestureDetector(
        onTap: onTapAnalysis,
        behavior: HitTestBehavior.opaque,
        child: Row(
          children: [
            const Icon(Icons.auto_awesome,
                size: 16, color: AppColors.terracotta),
            const SizedBox(width: 8),
            Text(
              'Анализ от Анны',
              style: AppTypography.bodyMedium
                  .copyWith(color: AppColors.terracotta),
            ),
            const SizedBox(width: 4),
            const Icon(
              Icons.arrow_forward,
              size: 14,
              color: AppColors.terracotta,
            ),
          ],
        ),
      );
    }

    return const SizedBox.shrink();
  }
}
