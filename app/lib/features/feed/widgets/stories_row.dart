import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../profile/providers/profile_provider.dart';
import '../../social/screens/friends_screen.dart' show SocialAvatar;
import '../../club/services/block_service.dart';
import '../feed_actions.dart';
import '../providers/feed_provider.dart';
import '../screens/story_viewer_screen.dart';
import '../services/feed_service.dart';

/// Ряд историй под шапкой Главной (UPDATES-PLAN H5, 18.12.2026): первым —
/// «Ваше фото» (новое фото в ленту), дальше кружки участниц с фото за сутки.
/// Непросмотренные — в винной обводке, просмотренные — в серой и в конце ряда.
/// Нет ни одной истории — ряд всё равно есть: с кнопкой «Ваше фото».
class StoriesRow extends ConsumerStatefulWidget {
  const StoriesRow({super.key});

  @override
  ConsumerState<StoriesRow> createState() => _StoriesRowState();
}

class _StoriesRowState extends ConsumerState<StoriesRow> {
  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      if (!ref.read(storiesProvider).loaded) ref.read(storiesProvider.notifier).load();
    });
  }

  void _open(List<StoryGroup> groups, int index) {
    Navigator.of(context).push(
      PageRouteBuilder(
        opaque: true,
        transitionDuration: const Duration(milliseconds: 220),
        pageBuilder: (_, __, ___) => StoryViewerScreen(groups: groups, initialGroup: index),
        transitionsBuilder: (_, anim, __, child) => FadeTransition(opacity: anim, child: child),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final st = ref.watch(storiesProvider);
    final blocked = ref.watch(blockedIdsProvider);
    final ordered = st.ordered.where((g) => !blocked.contains(g.author.id)).toList();
    final me = ref.watch(profileProvider).valueOrNull;
    final textScale = MediaQuery.textScalerOf(context).scale(12) / 12;
    const avatar = 62.0;
    final height = avatar + 10 + 18 * textScale + 14;

    return SizedBox(
      height: height,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
        itemCount: ordered.length + 1,
        separatorBuilder: (_, __) => const SizedBox(width: 14),
        itemBuilder: (context, i) {
          if (i == 0) {
            return _StoryBubble(
              label: 'Ваше фото',
              semantic: 'Добавить фото в ленту',
              size: avatar,
              ring: null,
              onTap: () => openNewPost(context, ref),
              child: Stack(
                clipBehavior: Clip.none,
                children: [
                  SocialAvatar(name: me?.name ?? '', avatarUrl: me?.avatarUrl, size: avatar),
                  Positioned(
                    right: -2,
                    bottom: -2,
                    child: Container(
                      width: 22,
                      height: 22,
                      decoration: BoxDecoration(
                        color: AppColors.terracotta,
                        shape: BoxShape.circle,
                        border: Border.all(color: AppColors.background, width: 2),
                      ),
                      child: const Icon(Icons.add, size: 14, color: Colors.white),
                    ),
                  ),
                ],
              ),
            );
          }
          final g = ordered[i - 1];
          final seen = st.isSeen(g);
          final name = g.isMe ? 'Вы' : (g.author.name.isEmpty ? 'Участница' : g.author.name);
          return _StoryBubble(
            label: name,
            semantic: seen ? 'Истории: $name, просмотрено' : 'Истории: $name, новые',
            size: avatar,
            ring: seen ? AppColors.coldGray : AppColors.terracotta,
            onTap: () => _open(ordered, i - 1),
            child: SocialAvatar(name: g.author.name, avatarUrl: g.author.avatarUrl, size: avatar - 6),
          );
        },
      ),
    );
  }
}

class _StoryBubble extends StatelessWidget {
  const _StoryBubble({
    required this.label,
    required this.semantic,
    required this.size,
    required this.ring,
    required this.onTap,
    required this.child,
  });

  final String label;
  final String semantic;
  final double size;
  final Color? ring;
  final VoidCallback onTap;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: semantic,
      excludeSemantics: true,
      child: GestureDetector(
        onTap: onTap,
        child: SizedBox(
          width: size + 6,
          child: Column(
            children: [
              Container(
                width: size,
                height: size,
                alignment: Alignment.center,
                decoration: ring == null
                    ? null
                    : BoxDecoration(
                        shape: BoxShape.circle,
                        border: Border.all(color: ring!, width: 2.5),
                      ),
                child: child,
              ),
              const SizedBox(height: 6),
              Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
                style: AppTypography.small.copyWith(color: AppColors.textPrimary),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
