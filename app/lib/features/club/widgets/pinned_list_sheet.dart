import 'package:flutter/material.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../models/chat_message.dart';
import 'pinned_message_banner.dart';

/// Шторка «Закреплённые» (CH1, 1.0.8): все закреплённые сообщения клуба,
/// последние сверху. Нажатие на строку — закрыть шторку и перейти к
/// сообщению в ленте (возвращает его id). У Анны у каждой строки «Открепить».
Future<String?> showPinnedListSheet(
  BuildContext context, {
  required List<ChatMessage> pins,
  required bool isAdmin,
  required Future<void> Function(String messageId) onUnpin,
}) {
  FocusScope.of(context).unfocus();
  return showModalBottomSheet<String>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    builder: (_) => _PinnedListSheet(
      pins: pins,
      isAdmin: isAdmin,
      onUnpin: onUnpin,
    ),
  );
}

class _PinnedListSheet extends StatefulWidget {
  const _PinnedListSheet({
    required this.pins,
    required this.isAdmin,
    required this.onUnpin,
  });

  final List<ChatMessage> pins;
  final bool isAdmin;
  final Future<void> Function(String messageId) onUnpin;

  @override
  State<_PinnedListSheet> createState() => _PinnedListSheetState();
}

class _PinnedListSheetState extends State<_PinnedListSheet> {
  late List<ChatMessage> _pins = List.of(widget.pins);

  static const _months = [
    'янв', 'фев', 'мар', 'апр', 'мая', 'июн',
    'июл', 'авг', 'сен', 'окт', 'ноя', 'дек',
  ];

  String _date(DateTime d) {
    final l = d.toLocal();
    final hh = l.hour.toString().padLeft(2, '0');
    final mm = l.minute.toString().padLeft(2, '0');
    return '${l.day} ${_months[l.month - 1]}, $hh:$mm';
  }

  Future<void> _unpin(ChatMessage m) async {
    setState(() => _pins = _pins.where((p) => p.id != m.id).toList());
    await widget.onUnpin(m.id);
    if (mounted && _pins.isEmpty) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final maxHeight = MediaQuery.of(context).size.height * 0.75;
    return Container(
      constraints: BoxConstraints(maxHeight: maxHeight),
      decoration: const BoxDecoration(
        color: AppColors.cardBackground,
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      child: SafeArea(
        top: false,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: Center(
                child: Container(
                  width: 40,
                  height: 4,
                  decoration: BoxDecoration(
                    color: AppColors.border,
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 16, 20, 8),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      'Закреплённые',
                      style: AppTypography.serifSectionTitle,
                    ),
                  ),
                  Text(
                    '${_pins.length}',
                    style: AppTypography.caption.copyWith(
                      color: AppColors.textSecondary,
                    ),
                  ),
                ],
              ),
            ),
            Flexible(
              child: ListView.separated(
                shrinkWrap: true,
                padding: const EdgeInsets.only(bottom: 16),
                itemCount: _pins.length,
                separatorBuilder: (_, __) => const Divider(
                  height: 1,
                  thickness: 1,
                  color: AppColors.surfaceMedium,
                ),
                itemBuilder: (context, i) {
                  final m = _pins[i];
                  final name =
                      m.author.name.isNotEmpty ? m.author.name : 'Участница';
                  return InkWell(
                    onTap: () => Navigator.of(context).pop(m.id),
                    child: Padding(
                      padding: EdgeInsets.fromLTRB(
                          20, 12, widget.isAdmin ? 4 : 20, 12),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Container(
                            width: 30,
                            height: 30,
                            decoration: BoxDecoration(
                              color: i == 0
                                  ? AppColors.terracotta
                                  : AppColors.beige,
                              borderRadius: BorderRadius.circular(8),
                            ),
                            child: Icon(
                              m.type == ChatMessageType.voice
                                  ? Icons.mic_none_rounded
                                  : m.type == ChatMessageType.image
                                      ? Icons.image_outlined
                                      : Icons.push_pin,
                              size: 16,
                              color: i == 0
                                  ? Colors.white
                                  : AppColors.terracotta,
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text.rich(
                                  TextSpan(children: [
                                    TextSpan(
                                      text: name,
                                      style: const TextStyle(
                                        color: AppColors.terracotta,
                                        fontWeight: FontWeight.w700,
                                      ),
                                    ),
                                    TextSpan(text: ' · ${_date(m.createdAt)}'),
                                  ]),
                                  style: AppTypography.micro.copyWith(
                                    color: AppColors.textMetadata,
                                  ),
                                ),
                                const SizedBox(height: 2),
                                Text(
                                  pinnedPreviewText(m),
                                  maxLines: 3,
                                  overflow: TextOverflow.ellipsis,
                                  style: AppTypography.body,
                                ),
                              ],
                            ),
                          ),
                          if (widget.isAdmin)
                            IconButton(
                              tooltip: 'Открепить',
                              onPressed: () => _unpin(m),
                              icon: const Icon(
                                Icons.close_rounded,
                                size: 20,
                                color: AppColors.textTertiary,
                              ),
                            ),
                        ],
                      ),
                    ),
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }
}
