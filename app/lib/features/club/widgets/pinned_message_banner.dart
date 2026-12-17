import 'package:flutter/material.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../models/chat_message.dart';

/// Превью закреплённого сообщения одной строкой (плашка и список закрепов).
String pinnedPreviewText(ChatMessage message) {
  if (message.isDeleted) return 'Сообщение удалено';
  if (message.type == ChatMessageType.image) {
    return message.text.trim().isEmpty ? 'Картинка' : message.text.trim();
  }
  if (message.type == ChatMessageType.voice) return 'Голосовое сообщение';
  return message.text;
}

/// Плашка закреплённого сообщения над лентой чата.
///
/// CH1 (1.0.8, просьба Анны 15.12): закрепов несколько, как в Telegram.
/// Слева столбик полосок — сколько закрепов и какой из них сейчас показан
/// ([index] из [total], 0 — последний закреплённый). Нажатие (onTap) ведёт к
/// показанному сообщению, а плашка переключается на следующее (решает
/// chat_tab). Значок справа (onShowAll) — список всех закреплённых.
///
/// ⚠️ 21.07.2026 — РЕДИЗАЙН ПОД БРЕНД САЙТА: светлая бежевая карточка, винный
/// акцент, чёрный текст превью. Скруглены НИЖНИЕ углы (14px) + мягкая тень.
class PinnedMessageBanner extends StatelessWidget {
  const PinnedMessageBanner({
    super.key,
    required this.message,
    this.index = 0,
    this.total = 1,
    this.onTap,
    this.onShowAll,
  });

  final ChatMessage message;
  final int index;
  final int total;
  final VoidCallback? onTap;
  final VoidCallback? onShowAll;

  static const double _bottomRadius = 14;

  /// Полосок в столбике не больше 4 — дальше они станут слишком тонкими;
  /// при большем числе закрепов окно из 4 полосок едет за текущим.
  static const int _maxBars = 4;

  @override
  Widget build(BuildContext context) {
    final preview = pinnedPreviewText(message);
    final label = total > 1
        ? 'Закреплено ${index + 1} из $total · ${message.author.name}'
        : 'Закреплено · ${message.author.name}';

    const radius = BorderRadius.only(
      bottomLeft: Radius.circular(_bottomRadius),
      bottomRight: Radius.circular(_bottomRadius),
    );

    return DecoratedBox(
      decoration: const BoxDecoration(
        borderRadius: radius,
        boxShadow: [
          BoxShadow(
            color: Color(0x1A000000),
            blurRadius: 6,
            offset: Offset(0, 2),
          ),
        ],
      ),
      child: ClipRRect(
        borderRadius: radius,
        child: Material(
          color: AppColors.beige,
          child: InkWell(
            onTap: onTap,
            child: SizedBox(
              width: double.infinity,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(12, 9, 4, 11),
                child: Row(
                  children: [
                    if (total > 1)
                      _PinBars(index: index, total: total)
                    else
                      // Один закреп — как раньше: винный квадрат-пин.
                      Container(
                        width: 30,
                        height: 30,
                        decoration: BoxDecoration(
                          color: AppColors.terracotta,
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: const Icon(
                          Icons.push_pin,
                          size: 16,
                          color: Colors.white,
                        ),
                      ),
                    SizedBox(width: total > 1 ? 10 : 11),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            label,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTypography.micro.copyWith(
                              color: AppColors.terracotta,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            preview,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTypography.caption.copyWith(
                              color: AppColors.textPrimary,
                            ),
                          ),
                        ],
                      ),
                    ),
                    if (onShowAll != null && total > 1)
                      IconButton(
                        onPressed: onShowAll,
                        tooltip: 'Все закреплённые',
                        icon: const Icon(
                          Icons.format_list_bulleted_rounded,
                          size: 22,
                          color: AppColors.terracotta,
                        ),
                      )
                    else if (onTap != null)
                      const Padding(
                        padding: EdgeInsets.only(right: 8),
                        child: Icon(
                          Icons.chevron_right,
                          size: 18,
                          color: AppColors.textSecondary,
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Столбик полосок: сверху — более ранние закрепы, снизу — последний.
class _PinBars extends StatelessWidget {
  const _PinBars({required this.index, required this.total});

  final int index;
  final int total;

  @override
  Widget build(BuildContext context) {
    final bars = total.clamp(1, PinnedMessageBanner._maxBars);
    // Полоски снизу вверх: 0 — последний закреплённый (снизу), дальше раньше.
    // Окно из [bars] полосок держит текущий закреп в поле зрения.
    final first = (index - bars + 1).clamp(0, total - bars);
    return SizedBox(
      width: 3,
      height: 34,
      child: Column(
        verticalDirection: VerticalDirection.up,
        children: [
          for (var i = 0; i < bars; i++) ...[
            if (i > 0) const SizedBox(height: 2),
            Expanded(
              child: Container(
                decoration: BoxDecoration(
                  color: first + i == index
                      ? AppColors.terracotta
                      : AppColors.terracotta.withOpacity(0.25),
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
