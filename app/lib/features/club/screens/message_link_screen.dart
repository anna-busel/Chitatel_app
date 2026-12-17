import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/router/routes.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/fit_or_scroll.dart';
import '../providers/chat_jump_provider.dart';
import '../providers/club_provider.dart';
import '../services/club_api_service.dart';

/// Открыть сообщение клуба по id: узнать клуб, выбрать его, открыть вкладку
/// «Чат» и прокрутить к сообщению (CH2, 1.0.8). false — нет доступа к клубу
/// или сообщение удалено.
Future<bool> openClubMessage(WidgetRef ref, GoRouter router, String messageId) async {
  final clubId = await ref.read(clubApiServiceProvider).locateMessage(messageId);
  if (clubId == null) return false;
  ref.read(chatJumpRequestProvider.notifier).state =
      ChatJumpRequest(clubId, messageId);
  if (ref.read(selectedClubIdProvider) != clubId) {
    ref.read(selectedClubIdProvider.notifier).state = clubId;
  }
  ref.read(clubOpenChatRequestProvider.notifier).state = true;
  router.go(Routes.club);
  return true;
}

/// Экран по ссылке https://api.chitatel.app/m/<id> (Universal Links / App
/// Links): пока ищем клуб — загрузка, потом сразу чат на этом сообщении.
/// Если доступа нет — объяснение и кнопка «В клуб».
class MessageLinkScreen extends ConsumerStatefulWidget {
  const MessageLinkScreen({super.key, required this.messageId});

  final String messageId;

  @override
  ConsumerState<MessageLinkScreen> createState() => _MessageLinkScreenState();
}

class _MessageLinkScreenState extends ConsumerState<MessageLinkScreen> {
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _open());
  }

  Future<void> _open() async {
    final router = GoRouter.of(context);
    final ok = await openClubMessage(ref, router, widget.messageId.toLowerCase());
    if (!ok && mounted) setState(() => _failed = true);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.background,
        elevation: 0,
        leading: IconButton(
          icon: const Icon(Icons.close),
          tooltip: 'Закрыть',
          onPressed: () => context.go(Routes.home),
        ),
      ),
      body: SafeArea(
        child: _failed
            ? FitOrScroll(
                padding: const EdgeInsets.fromLTRB(24, 24, 24, 32),
                child: Column(
                  children: [
                    const Spacer(),
                    Text(
                      'Сообщение недоступно',
                      textAlign: TextAlign.center,
                      style: AppTypography.serifSectionTitle,
                    ),
                    const SizedBox(height: 12),
                    Text(
                      'Его удалили, или этот клуб не входит в вашу подписку.',
                      textAlign: TextAlign.center,
                      style: AppTypography.body.copyWith(
                        color: AppColors.textSecondary,
                      ),
                    ),
                    const Spacer(),
                    SizedBox(
                      width: double.infinity,
                      child: FilledButton(
                        style: FilledButton.styleFrom(
                          backgroundColor: AppColors.terracotta,
                          minimumSize: const Size.fromHeight(48),
                        ),
                        onPressed: () => context.go(Routes.club),
                        child: const Text('В клуб'),
                      ),
                    ),
                  ],
                ),
              )
            : const Center(
                child: CircularProgressIndicator(color: AppColors.terracotta),
              ),
      ),
    );
  }
}
