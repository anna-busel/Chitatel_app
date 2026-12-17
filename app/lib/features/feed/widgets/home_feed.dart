import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/router/routes.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../club/services/block_service.dart';
import '../feed_actions.dart';
import '../providers/feed_provider.dart';
import 'feed_card.dart';

/// Лента фото внизу Главной (UPDATES-PLAN H5, 18.12.2026), слайвером: карточки
/// строятся по мере прокрутки, следующую страницу подгружает HomeScreen, когда
/// до конца остаётся меньше экрана ([HomeFeedSliver.loadMoreIfNeeded]).
class HomeFeedSliver extends ConsumerStatefulWidget {
  const HomeFeedSliver({super.key});

  /// Для NotificationListener Главной: подгрузить, если близко к концу.
  static void loadMoreIfNeeded(WidgetRef ref, ScrollMetrics m) {
    if (m.axis != Axis.vertical) return;
    if (m.extentAfter < m.viewportDimension * 1.5) {
      ref.read(feedProvider.notifier).loadMore();
    }
  }

  @override
  ConsumerState<HomeFeedSliver> createState() => _HomeFeedSliverState();
}

class _HomeFeedSliverState extends ConsumerState<HomeFeedSliver> {
  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      final st = ref.read(feedProvider);
      if (!st.loaded && !st.loading) ref.read(feedProvider.notifier).refresh();
    });
  }

  @override
  Widget build(BuildContext context) {
    final st = ref.watch(feedProvider);
    // Заблокировала в чате или в профиле — её фото пропадают сразу, сервер
    // их больше не пришлёт.
    final blocked = ref.watch(blockedIdsProvider);
    final posts = st.posts.where((p) => !blocked.contains(p.author.id)).toList();

    Widget header() => Padding(
          padding: const EdgeInsets.fromLTRB(20, 8, 12, 12),
          child: Row(
            children: [
              Expanded(child: Text('Лента', style: AppTypography.serifSectionTitle)),
              TextButton.icon(
                onPressed: () => openNewPost(context, ref),
                icon: const Icon(Icons.add_a_photo_outlined, size: 20, color: AppColors.terracotta),
                label: Text('Фото',
                    style: AppTypography.bodyMedium.copyWith(color: AppColors.terracotta)),
              ),
            ],
          ),
        );

    Widget tail() {
      if (st.loadingMore || (st.loading && posts.isEmpty)) {
        return const Padding(
          padding: EdgeInsets.symmetric(vertical: 24),
          child: Center(
            child: SizedBox(
              width: 24,
              height: 24,
              child: CircularProgressIndicator(strokeWidth: 2.5, color: AppColors.terracotta),
            ),
          ),
        );
      }
      if (st.failed && posts.isEmpty) {
        return _FeedNote(
          text: 'Не удалось загрузить ленту',
          action: 'Повторить',
          onAction: () => ref.read(feedProvider.notifier).refresh(),
        );
      }
      if (st.loaded && posts.isEmpty) {
        return _FeedNote(
          text: 'Здесь будут фото книг, которые читают участницы. Поделитесь первой',
          action: 'Добавить фото',
          onAction: () => openNewPost(context, ref),
        );
      }
      return const SizedBox(height: 8);
    }

    return SliverList.builder(
      itemCount: posts.length + 2,
      itemBuilder: (context, i) {
        if (i == 0) return header();
        if (i == posts.length + 1) return tail();
        final post = posts[i - 1];
        return FeedCard(key: ValueKey(post.id), post: post);
      },
    );
  }
}

class _FeedNote extends StatelessWidget {
  const _FeedNote({required this.text, required this.action, required this.onAction});

  final String text;
  final String action;
  final VoidCallback onAction;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 8, 20, 16),
      child: Column(
        children: [
          Text(
            text,
            textAlign: TextAlign.center,
            style: AppTypography.body.copyWith(color: AppColors.textSecondary),
          ),
          const SizedBox(height: 8),
          TextButton(
            onPressed: onAction,
            child: Text(action,
                style: AppTypography.bodyMedium.copyWith(color: AppColors.terracotta)),
          ),
        ],
      ),
    );
  }
}

/// Гостю вместо ленты — приглашение (H6, решение Анны 26.10: лента только
/// после регистрации).
class HomeFeedGuestCard extends StatelessWidget {
  const HomeFeedGuestCard({super.key});

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.fromLTRB(20, 8, 20, 0),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.cardBackground,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Лента участниц', style: AppTypography.serifSectionTitle),
          const SizedBox(height: 6),
          Text(
            'Фото книг, которые читают участницы. Войдите, чтобы смотреть ленту и делиться своими фото',
            style: AppTypography.body.copyWith(color: AppColors.textSecondary),
          ),
          const SizedBox(height: 12),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: AppColors.terracotta,
              minimumSize: const Size.fromHeight(46),
            ),
            onPressed: () => context.push(Routes.login),
            child: const Text('Войти или зарегистрироваться'),
          ),
        ],
      ),
    );
  }
}
