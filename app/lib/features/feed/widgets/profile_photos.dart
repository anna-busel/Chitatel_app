import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../feed_actions.dart';
import '../providers/feed_provider.dart';
import '../screens/story_viewer_screen.dart';
import '../services/feed_service.dart';

/// Фото участницы в профиле (UPDATES-PLAN H, 18.12.2026): история пропадает
/// из ряда на Главной через сутки, а здесь остаётся. Сетка 3 в ряд из
/// превью, тап — полноэкранный просмотр с этого фото. Последние 18 фото.
class ProfilePhotosSection extends ConsumerStatefulWidget {
  const ProfilePhotosSection({super.key, required this.userId, required this.isMe});

  final String userId;
  final bool isMe;

  @override
  ConsumerState<ProfilePhotosSection> createState() => _ProfilePhotosSectionState();
}

class _ProfilePhotosSectionState extends ConsumerState<ProfilePhotosSection> {
  static const _max = 18;
  List<FeedPost>? _posts;
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final page = await ref.read(feedServiceProvider).fetchFeed(userId: widget.userId);
      if (!mounted) return;
      setState(() {
        _posts = page.posts.take(_max).toList();
        _failed = false;
      });
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    }
  }

  void _open(FeedPost post) {
    final posts = _posts ?? const [];
    if (posts.isEmpty) return;
    // В просмотре фото идут от старых к новым, как в историях.
    final group = StoryGroup(
      author: posts.first.author,
      posts: posts.reversed.toList(),
      isMe: widget.isMe,
      isFriend: false,
    );
    Navigator.of(context)
        .push(MaterialPageRoute(
          fullscreenDialog: true,
          builder: (_) => StoryViewerScreen(groups: [group], initialPostId: post.id),
        ))
        .then((_) {
      if (mounted) _load();
    });
  }

  @override
  Widget build(BuildContext context) {
    // Новое фото, удаление или блокировка в ленте — перечитать сетку.
    ref.listen<FeedState>(feedProvider, (prev, next) {
      if (prev != null && prev.posts.length != next.posts.length) _load();
    });
    final posts = _posts;
    if (posts == null) {
      return _failed
          ? TextButton(
              onPressed: _load,
              child: Text('Не удалось загрузить фото. Повторить',
                  style: AppTypography.caption.copyWith(color: AppColors.terracotta)),
            )
          : const SizedBox(height: 40);
    }
    if (posts.isEmpty) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            widget.isMe
                ? 'Здесь будут ваши фото из ленты на Главной'
                : 'Пока нет фото',
            style: AppTypography.caption.copyWith(color: AppColors.textSecondary),
          ),
          if (widget.isMe)
            TextButton.icon(
              onPressed: () => openNewPost(context, ref),
              icon: const Icon(Icons.add_a_photo_outlined, size: 18, color: AppColors.terracotta),
              label: Text('Добавить фото',
                  style: AppTypography.bodyMedium.copyWith(color: AppColors.terracotta)),
            ),
        ],
      );
    }
    return GridView.builder(
      shrinkWrap: true,
      physics: const NeverScrollableScrollPhysics(),
      padding: EdgeInsets.zero,
      itemCount: posts.length,
      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
        crossAxisCount: 3,
        mainAxisSpacing: 4,
        crossAxisSpacing: 4,
      ),
      itemBuilder: (context, i) {
        final post = posts[i];
        return Semantics(
          button: true,
          label: post.caption.isEmpty ? 'Фото' : 'Фото: ${post.caption}',
          excludeSemantics: true,
          child: GestureDetector(
            onTap: () => _open(post),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(6),
              child: CachedNetworkImage(
                imageUrl: post.previewUrl,
                fit: BoxFit.cover,
                memCacheWidth: 360,
                placeholder: (_, __) => Container(color: AppColors.surfaceMedium),
                errorWidget: (_, __, ___) => Container(color: AppColors.surfaceMedium),
              ),
            ),
          ),
        );
      },
    );
  }
}
