import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';
import '../../core/network/network_error.dart';
import '../../core/router/routes.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../shared/widgets/community_rules_sheet.dart';
import '../../shared/widgets/fit_or_scroll.dart';
import '../../shared/widgets/report_sheet.dart';
import '../profile/providers/profile_provider.dart';
import 'providers/feed_provider.dart';
import 'screens/new_post_screen.dart';
import 'services/feed_service.dart';

/// Общие действия ленты (UPDATES-PLAN H, 18.12.2026): лайк, меню фото
/// (удалить своё, пожаловаться, заблокировать, Анне — скрыть), новое фото.
/// Ими пользуются карточка ленты, просмотр историй и профиль.
///
/// Apple 1.2 / Google UGC: на каждом фото — жалоба и блокировка автора;
/// Анна скрывает фото у всех; публикация — после правил сообщества.

void _snack(BuildContext context, String text, {bool error = false}) {
  ScaffoldMessenger.of(context).showSnackBar(SnackBar(
    content: Text(text),
    backgroundColor: error ? AppColors.error : AppColors.textPrimary,
  ));
}

/// Лайк: и в ленте, и в историях.
Future<void> toggleFeedLike(BuildContext context, WidgetRef ref, FeedPost post) async {
  try {
    final fresh = await ref.read(feedProvider.notifier).toggleLike(post);
    ref.read(storiesProvider.notifier).applyPost(fresh);
  } catch (e) {
    if (context.mounted) {
      _snack(context, userMessageFor(e, fallback: 'Не удалось поставить лайк'), error: true);
    }
  }
}

void _removeEverywhere(WidgetRef ref, String postId) {
  ref.read(feedProvider.notifier).removeLocal(postId);
  ref.read(storiesProvider.notifier).removeLocal(postId);
}

void _removeAuthorEverywhere(WidgetRef ref, String authorId) {
  ref.read(feedProvider.notifier).removeAuthor(authorId);
  ref.read(storiesProvider.notifier).removeAuthor(authorId);
}

/// Меню фото («⋯»). Возвращает true, если фото пропало с экрана (удалила,
/// пожаловалась, заблокировала автора, Анна скрыла) — просмотр историй
/// переходит дальше.
Future<bool> showFeedPostMenu(BuildContext context, WidgetRef ref, FeedPost post) async {
  final isAdmin = ref.read(isAdminProvider);
  final action = await showModalBottomSheet<String>(
    context: context,
    backgroundColor: AppColors.background,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
    ),
    builder: (ctx) => SafeArea(
      child: SheetScroll(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(height: 8),
            if (!post.isMine && post.author.id.isNotEmpty)
              ListTile(
                leading: const Icon(Icons.person_outline, color: AppColors.textSecondary),
                title: Text('Профиль автора', style: AppTypography.body),
                onTap: () => Navigator.of(ctx).pop('profile'),
              ),
            if (post.isMine)
              ListTile(
                leading: const Icon(Icons.delete_outline, color: AppColors.error),
                title: Text('Удалить фото',
                    style: AppTypography.body.copyWith(color: AppColors.error)),
                onTap: () => Navigator.of(ctx).pop('delete'),
              )
            else ...[
              ListTile(
                leading: const Icon(Icons.flag_outlined, color: AppColors.textSecondary),
                title: Text('Пожаловаться', style: AppTypography.body),
                onTap: () => Navigator.of(ctx).pop('report'),
              ),
              if (!post.author.isAdmin)
                ListTile(
                  leading: const Icon(Icons.block, color: AppColors.textSecondary),
                  title: Text(
                    post.author.name.isEmpty
                        ? 'Заблокировать автора'
                        : 'Заблокировать ${post.author.name}',
                    style: AppTypography.body,
                  ),
                  onTap: () => Navigator.of(ctx).pop('block'),
                ),
              if (isAdmin)
                ListTile(
                  leading: const Icon(Icons.visibility_off_outlined, color: AppColors.error),
                  title: Text('Скрыть у всех',
                      style: AppTypography.body.copyWith(color: AppColors.error)),
                  onTap: () => Navigator.of(ctx).pop('hide'),
                ),
            ],
            const SizedBox(height: 8),
          ],
        ),
      ),
    ),
  );
  if (action == null || !context.mounted) return false;

  switch (action) {
    case 'profile':
      context.push(Routes.userProfile(post.author.id));
      return false;
    case 'delete':
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Удалить фото?'),
          content: const Text('Фото пропадёт из ленты и историй. День серии останется засчитанным.'),
          actions: [
            TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: const Text('Отмена')),
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(true),
              child: const Text('Удалить', style: TextStyle(color: AppColors.error)),
            ),
          ],
        ),
      );
      if (ok != true || !context.mounted) return false;
      try {
        await ref.read(feedServiceProvider).delete(post.id);
        _removeEverywhere(ref, post.id);
        if (context.mounted) _snack(context, 'Фото удалено');
        return true;
      } catch (e) {
        if (context.mounted) {
          _snack(context, userMessageFor(e, fallback: 'Не удалось удалить фото'), error: true);
        }
        return false;
      }
    case 'report':
      var blocked = false;
      final sent = await showReportSheet(
        context,
        ref,
        targetType: 'feed_post',
        targetId: post.id,
        authorId: post.author.id,
        authorName: post.author.name,
        canBlock: !post.author.isAdmin,
        onBlocked: () {
          blocked = true;
          _removeAuthorEverywhere(ref, post.author.id);
        },
      );
      // Пожаловалась — фото у неё больше не показываем.
      if (sent && !blocked) _removeEverywhere(ref, post.id);
      return sent || blocked;
    case 'block':
      final done = await confirmAndBlockAuthor(
        context,
        ref,
        userId: post.author.id,
        name: post.author.name,
        onBlocked: () => _removeAuthorEverywhere(ref, post.author.id),
      );
      return done;
    case 'hide':
      try {
        await ref.read(feedServiceProvider).hide(post.id);
        _removeEverywhere(ref, post.id);
        if (context.mounted) _snack(context, 'Фото скрыто у всех');
        return true;
      } catch (e) {
        if (context.mounted) {
          _snack(context, userMessageFor(e, fallback: 'Не удалось скрыть фото'), error: true);
        }
        return false;
      }
  }
  return false;
}

/// «Камера или галерея» → снимок → экран нового фото. [forStreak] — с экрана
/// серии (фото дня): то же фото в ленту, ответ серии. Возвращает результат
/// публикации или null.
Future<NewPostResult?> openNewPost(
  BuildContext context,
  WidgetRef ref, {
  bool forStreak = false,
}) async {
  final source = await showModalBottomSheet<ImageSource>(
    context: context,
    backgroundColor: AppColors.background,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
    ),
    builder: (ctx) => SafeArea(
      child: SheetScroll(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(height: 8),
            ListTile(
              leading: const Icon(Icons.photo_camera_outlined, color: AppColors.terracotta),
              title: Text('Сделать фото', style: AppTypography.body),
              onTap: () => Navigator.of(ctx).pop(ImageSource.camera),
            ),
            ListTile(
              leading: const Icon(Icons.photo_library_outlined, color: AppColors.terracotta),
              title: Text('Выбрать из галереи', style: AppTypography.body),
              onTap: () => Navigator.of(ctx).pop(ImageSource.gallery),
            ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    ),
  );
  if (source == null || !context.mounted) return null;
  // Правила сообщества — до съёмки, чтобы не снимать зря.
  if (!await ensureCommunityRulesAccepted(context, ref)) return null;
  if (!context.mounted) return null;
  XFile? picked;
  try {
    picked = await ImagePicker().pickImage(
      source: source,
      maxWidth: 1600,
      maxHeight: 1600,
      imageQuality: 85,
    );
  } catch (_) {
    if (context.mounted) _snack(context, 'Не удалось открыть фото', error: true);
    return null;
  }
  if (picked == null || !context.mounted) return null;
  final result = await Navigator.of(context).push<NewPostResult>(
    MaterialPageRoute(
      fullscreenDialog: true,
      builder: (_) => NewPostScreen(imagePath: picked!.path, forStreak: forStreak),
    ),
  );
  if (result != null && result.post != null) {
    ref.read(feedProvider.notifier).prepend(result.post!);
    ref.read(storiesProvider.notifier).addMine(result.post!);
  } else if (result != null) {
    // Фото дня с экрана серии: пост создал сервер — перечитать ленту.
    ref.read(feedProvider.notifier).refresh();
    ref.read(storiesProvider.notifier).load();
  }
  return result;
}
