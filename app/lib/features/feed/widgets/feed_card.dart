import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/router/routes.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../social/screens/friends_screen.dart' show SocialAvatar;
import '../feed_actions.dart';
import '../screens/story_viewer_screen.dart';
import '../services/feed_service.dart';

/// «5 мин», «3 ч», «вчера», «12 декабря».
String feedTimeLabel(DateTime at, [DateTime? now]) {
  final n = now ?? DateTime.now();
  final diff = n.difference(at);
  if (diff.inMinutes < 1) return 'только что';
  if (diff.inMinutes < 60) return '${diff.inMinutes} мин';
  if (diff.inHours < 24 && n.day == at.day) return '${diff.inHours} ч';
  final today = DateTime(n.year, n.month, n.day);
  final day = DateTime(at.year, at.month, at.day);
  final days = today.difference(day).inDays;
  if (days == 1) return 'вчера';
  const months = [
    'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
    'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
  ];
  final label = '${at.day} ${months[at.month - 1]}';
  return at.year == n.year ? label : '$label ${at.year}';
}

/// Кнопка «❤️ N» (своя реакция — её смайл) — в просмотре историй и в ленте,
/// пока у фото нет реакций.
class FeedLikeButton extends StatelessWidget {
  const FeedLikeButton({
    super.key,
    required this.post,
    required this.onTap,
    this.light = false,
  });

  final FeedPost post;
  final VoidCallback onTap;

  /// Белая — поверх фото в историях.
  final bool light;

  /// Вид как у реакции в чате клуба (`_ReactionsRow` в chat_message_bubble):
  /// «таблетка» с ❤️ и числом, свой лайк — винная рамка и винное число.
  @override
  Widget build(BuildContext context) {
    final mine = post.myReaction != null;
    final emoji = post.myReaction ?? '❤️';
    final Color bg;
    final Color borderColor;
    final Color countColor;
    if (light) {
      // Поверх фото в историях: тёмная подложка, чтобы было видно.
      bg = mine
          ? AppColors.terracotta.withOpacity(0.85)
          : Colors.black.withOpacity(0.35);
      borderColor = mine ? AppColors.terracotta : Colors.white.withOpacity(0.5);
      countColor = Colors.white;
    } else {
      bg = mine
          ? AppColors.terracotta.withOpacity(0.12)
          : AppColors.surfaceLight;
      borderColor = mine ? AppColors.terracotta : AppColors.border;
      countColor = mine ? AppColors.terracotta : AppColors.textSecondary;
    }
    return Semantics(
      button: true,
      label: mine
          ? 'Убрать реакцию, сейчас ${post.likeCount}'
          : 'Поставить реакцию, сейчас ${post.likeCount}',
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Padding(
          // Запас вокруг «таблетки», чтобы попасть пальцем.
          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 6),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
            decoration: BoxDecoration(
              color: bg,
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: borderColor, width: mine ? 1.4 : 1),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(emoji, style: const TextStyle(fontSize: 16)),
                if (post.likeCount > 0) ...[
                  const SizedBox(width: 5),
                  Text(
                    '${post.likeCount}',
                    style: AppTypography.small.copyWith(
                      color: countColor,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Реакции под фото — как под сообщением в чате клуба (`_ReactionsRow`):
/// «таблетка» на каждый смайл с числом, своя — винная рамка. Нажатие на
/// таблетку ставит или снимает этот смайл. Реакций нет — одна ❤️.
class FeedReactionsRow extends ConsumerWidget {
  const FeedReactionsRow({super.key, required this.post});

  final FeedPost post;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (post.reactions.isEmpty) {
      return FeedLikeButton(post: post, onTap: () => toggleFeedLike(context, ref, post));
    }
    return Wrap(
      spacing: 2,
      children: [
        for (final r in post.reactions)
          _ReactionChip(
            emoji: r.emoji,
            count: r.count,
            mine: post.myReaction == r.emoji,
            onTap: () => reactToFeedPost(context, ref, post, r.emoji),
          ),
      ],
    );
  }
}

class _ReactionChip extends StatelessWidget {
  const _ReactionChip({
    required this.emoji,
    required this.count,
    required this.mine,
    required this.onTap,
  });

  final String emoji;
  final int count;
  final bool mine;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: mine ? 'Убрать реакцию $emoji, $count' : 'Реакция $emoji, $count',
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 6),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
            decoration: BoxDecoration(
              color: mine ? AppColors.terracotta.withOpacity(0.12) : AppColors.surfaceLight,
              borderRadius: BorderRadius.circular(14),
              border: Border.all(
                color: mine ? AppColors.terracotta : AppColors.border,
                width: mine ? 1.4 : 1,
              ),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(emoji, style: const TextStyle(fontSize: 16)),
                const SizedBox(width: 5),
                Text(
                  '$count',
                  style: AppTypography.small.copyWith(
                    color: mine ? AppColors.terracotta : AppColors.textSecondary,
                    fontWeight: FontWeight.w700,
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

/// Книга под фото: обложка и название.
class FeedBookChip extends StatelessWidget {
  const FeedBookChip({super.key, required this.book, this.light = false});

  final FeedBook book;
  final bool light;

  @override
  Widget build(BuildContext context) {
    final cover = book.coverUrl;
    final text = book.author.isEmpty ? book.title : '${book.title} · ${book.author}';
    final chip = Container(
      padding: const EdgeInsets.fromLTRB(4, 4, 10, 4),
      decoration: BoxDecoration(
        color: light ? Colors.black.withOpacity(0.35) : AppColors.surfaceLight,
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          ClipRRect(
            borderRadius: BorderRadius.circular(4),
            child: SizedBox(
              width: 24,
              height: 34,
              child: cover == null
                  ? Container(
                      color: AppColors.beige,
                      child: const Icon(Icons.menu_book, size: 14, color: AppColors.textTertiary),
                    )
                  : CachedNetworkImage(
                      imageUrl: cover,
                      fit: BoxFit.cover,
                      errorWidget: (_, __, ___) => Container(color: AppColors.beige),
                    ),
            ),
          ),
          const SizedBox(width: 8),
          Flexible(
            child: Text(
              text,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: AppTypography.caption.copyWith(
                color: light ? Colors.white : AppColors.textPrimary,
              ),
            ),
          ),
        ],
      ),
    );
    final id = book.bookId;
    if (id == null) return chip;
    return GestureDetector(
      onTap: () => context.push(Routes.book(id)),
      child: chip,
    );
  }
}

/// Карточка фото в ленте на Главной (H5): автор, время, фото, реакции, книга,
/// подпись. Как в чате клуба (23.12.2026): нажатие на фото — открыть целиком,
/// двойное — ❤️, зажатие и «⋯» — смайлы и меню (удалить своё / пожаловаться /
/// заблокировать / Анне — скрыть).
class FeedCard extends ConsumerWidget {
  const FeedCard({super.key, required this.post});

  final FeedPost post;

  /// Фото целиком — тот же просмотр, что у историй и фото в профиле, но без
  /// таймера.
  void _openFull(BuildContext context) {
    Navigator.of(context).push(MaterialPageRoute(
      fullscreenDialog: true,
      builder: (_) => StoryViewerScreen(
        groups: [
          StoryGroup(author: post.author, posts: [post], isMe: post.isMine, isFriend: false),
        ],
        initialPostId: post.id,
        autoAdvance: false,
      ),
    ));
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final width = MediaQuery.sizeOf(context).width;
    final dpr = MediaQuery.devicePixelRatioOf(context);
    void openAuthor() {
      if (post.author.id.isEmpty) return;
      context.push(Routes.userProfile(post.author.id));
    }

    return Container(
      margin: const EdgeInsets.only(bottom: 18),
      color: AppColors.cardBackground,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 10, 4, 10),
            child: Row(
              children: [
                Expanded(
                  child: InkWell(
                    onTap: openAuthor,
                    child: Row(
                      children: [
                        SocialAvatar(name: post.author.name, avatarUrl: post.author.avatarUrl, size: 36),
                        const SizedBox(width: 10),
                        Flexible(
                          child: Text(
                            post.author.name.isEmpty ? 'Участница' : post.author.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTypography.bodyMedium,
                          ),
                        ),
                        const SizedBox(width: 8),
                        Text(
                          feedTimeLabel(post.createdAt),
                          style: AppTypography.small.copyWith(color: AppColors.textMetadata),
                        ),
                      ],
                    ),
                  ),
                ),
                IconButton(
                  tooltip: 'Ещё',
                  icon: const Icon(Icons.more_horiz, color: AppColors.textSecondary),
                  onPressed: () => showFeedPostMenu(context, ref, post),
                ),
              ],
            ),
          ),
          GestureDetector(
            onTap: () => _openFull(context),
            onDoubleTap: () => doubleTapFeedLike(context, ref, post),
            onLongPress: () {
              HapticFeedback.mediumImpact();
              showFeedPostMenu(context, ref, post);
            },
            child: AspectRatio(
              aspectRatio: post.aspectRatio,
              child: CachedNetworkImage(
                imageUrl: post.photoUrl,
                fit: BoxFit.cover,
                memCacheWidth: (width * dpr).round(),
                placeholder: (_, __) => Container(color: AppColors.surfaceMedium),
                errorWidget: (_, __, ___) => Container(
                  color: AppColors.surfaceMedium,
                  child: const Icon(Icons.broken_image_outlined, color: AppColors.textTertiary),
                ),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(8, 6, 16, 0),
            child: Row(
              children: [
                Flexible(child: FeedReactionsRow(post: post)),
                const SizedBox(width: 8),
                if (post.book != null)
                  Flexible(
                    child: Align(
                      alignment: Alignment.centerRight,
                      child: FeedBookChip(book: post.book!),
                    ),
                  ),
              ],
            ),
          ),
          if (post.caption.isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 6, 16, 4),
              child: Text(post.caption, style: AppTypography.body),
            ),
          const SizedBox(height: 8),
        ],
      ),
    );
  }
}
