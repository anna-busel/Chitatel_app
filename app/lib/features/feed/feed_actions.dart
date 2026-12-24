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
import '../../shared/utils/photo_crop.dart';
import '../../shared/widgets/report_sheet.dart';
import '../profile/providers/profile_provider.dart';
import 'providers/feed_provider.dart';
import 'screens/new_post_screen.dart';
import 'services/feed_service.dart';

/// Общие действия ленты (UPDATES-PLAN H, 18.12.2026): реакции, меню фото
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

/// Реакция смайлом (как в чате клуба): и в ленте, и в историях. Тот же смайл
/// ещё раз — снять, другой — заменить.
Future<void> reactToFeedPost(
  BuildContext context,
  WidgetRef ref,
  FeedPost post,
  String emoji,
) async {
  try {
    final fresh = await ref.read(feedProvider.notifier).react(post, emoji);
    ref.read(storiesProvider.notifier).applyPost(fresh);
  } catch (e) {
    if (context.mounted) {
      _snack(context, userMessageFor(e, fallback: 'Не удалось поставить реакцию'), error: true);
    }
  }
}

/// Кнопка-сердце (истории, пустая лента реакций): есть своя реакция — снять,
/// нет — поставить ❤️.
Future<void> toggleFeedLike(BuildContext context, WidgetRef ref, FeedPost post) =>
    reactToFeedPost(context, ref, post, post.myReaction ?? '❤️');

/// Двойное нажатие по фото — ❤️ (если уже ❤️, ничего не меняет).
Future<void> doubleTapFeedLike(BuildContext context, WidgetRef ref, FeedPost post) async {
  if (post.myReaction == '❤️') return;
  await reactToFeedPost(context, ref, post, '❤️');
}

void _removeEverywhere(WidgetRef ref, String postId) {
  ref.read(feedProvider.notifier).removeLocal(postId);
  ref.read(storiesProvider.notifier).removeLocal(postId);
}

void _removeAuthorEverywhere(WidgetRef ref, String authorId) {
  ref.read(feedProvider.notifier).removeAuthor(authorId);
  ref.read(storiesProvider.notifier).removeAuthor(authorId);
}

/// Меню фото («⋯» и зажатие), как меню сообщения в чате клуба: сверху ряд
/// смайлов-реакций, под ним действия. Возвращает true, если фото пропало с экрана (удалила,
/// пожаловалась, заблокировала автора, Анна скрыла) — просмотр историй
/// переходит дальше.
Future<bool> showFeedPostMenu(BuildContext context, WidgetRef ref, FeedPost post) async {
  final isAdmin = ref.read(isAdminProvider);
  final action = await showGeneralDialog<String>(
    context: context,
    barrierDismissible: true,
    barrierLabel: 'Меню фото',
    barrierColor: Colors.black.withOpacity(0.45),
    transitionDuration: const Duration(milliseconds: 180),
    pageBuilder: (ctx, _, __) => _FeedActionMenu(post: post, isAdmin: isAdmin),
    transitionBuilder: (ctx, anim, _, child) => FadeTransition(
      opacity: anim,
      child: ScaleTransition(
        scale: Tween<double>(begin: 0.85, end: 1.0)
            .animate(CurvedAnimation(parent: anim, curve: Curves.easeOutBack)),
        child: child,
      ),
    ),
  );
  if (action == null || !context.mounted) return false;

  if (action.startsWith('react:')) {
    await reactToFeedPost(context, ref, post, action.substring(6));
    return false;
  }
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
  // Выбор зоны (23.12.2026): рамка 4:5 / 1:1 / 4:3 / 16:9 — в ленте фото
  // видно целиком. Закрыла окно — фото не публикуем.
  String? path;
  try {
    path = await cropFeedPhoto(picked.path);
  } catch (_) {
    if (context.mounted) _snack(context, 'Не удалось обрезать фото', error: true);
    return null;
  }
  if (path == null || !context.mounted) return null;
  final result = await Navigator.of(context).push<NewPostResult>(
    MaterialPageRoute(
      fullscreenDialog: true,
      builder: (_) => NewPostScreen(imagePath: path!, forStreak: forStreak),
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

/// Меню фото — как `_ActionMenuContent` чата клуба: «пилюля» со смайлами,
/// под ней карточка действий. Выбор возвращается строкой: `react:<смайл>`,
/// `profile`, `delete`, `report`, `block`, `hide`.
class _FeedActionMenu extends StatelessWidget {
  const _FeedActionMenu({required this.post, required this.isAdmin});

  final FeedPost post;
  final bool isAdmin;

  @override
  Widget build(BuildContext context) {
    Widget tile(IconData icon, String label, String value, {bool danger = false}) {
      final color = danger ? AppColors.error : null;
      return InkWell(
        onTap: () => Navigator.of(context).pop(value),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
          child: Row(
            children: [
              Icon(icon, size: 21, color: color ?? AppColors.textSecondary),
              const SizedBox(width: 14),
              Expanded(
                child: Text(label, style: AppTypography.body.copyWith(color: color)),
              ),
            ],
          ),
        ),
      );
    }

    final authorName = post.author.name;
    return Center(
      child: SheetScroll(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 32, vertical: 24),
          child: Material(
            color: Colors.transparent,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                  decoration: BoxDecoration(
                    color: AppColors.cardBackground,
                    borderRadius: BorderRadius.circular(28),
                    boxShadow: AppColors.cardShadow,
                  ),
                  // 24.12.2026: 6 смайликов ~316 pt, на узких экранах (iPhone SE/mini,
                  // Android 360) не влезают — уменьшаем ряд целиком.
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: kFeedReactions.map((emoji) {
                      final mine = post.myReaction == emoji;
                      return Semantics(
                        button: true,
                        label: mine ? 'Убрать реакцию $emoji' : 'Реакция $emoji',
                        child: GestureDetector(
                          onTap: () => Navigator.of(context).pop('react:$emoji'),
                          child: Container(
                            margin: const EdgeInsets.symmetric(horizontal: 2),
                            padding: const EdgeInsets.all(8),
                            decoration: BoxDecoration(
                              color: mine
                                  ? AppColors.terracotta.withOpacity(0.15)
                                  : Colors.transparent,
                              shape: BoxShape.circle,
                            ),
                            child: Text(
                              emoji,
                              style: const TextStyle(fontSize: 30),
                              textScaler: TextScaler.noScaling,
                            ),
                          ),
                        ),
                      );
                    }).toList(),
                    ),
                  ),
                ),
                const SizedBox(height: 10),
                Container(
                  width: 260,
                  decoration: BoxDecoration(
                    color: AppColors.cardBackground,
                    borderRadius: BorderRadius.circular(16),
                    boxShadow: AppColors.cardShadow,
                  ),
                  clipBehavior: Clip.antiAlias,
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (!post.isMine && post.author.id.isNotEmpty)
                        tile(Icons.person_outline, 'Профиль автора', 'profile'),
                      if (post.isMine)
                        tile(Icons.delete_outline, 'Удалить фото', 'delete', danger: true)
                      else ...[
                        tile(Icons.flag_outlined, 'Пожаловаться', 'report'),
                        if (!post.author.isAdmin)
                          tile(
                            Icons.block,
                            authorName.isEmpty
                                ? 'Заблокировать автора'
                                : 'Заблокировать $authorName',
                            'block',
                          ),
                        if (isAdmin)
                          tile(Icons.visibility_off_outlined, 'Скрыть у всех', 'hide',
                              danger: true),
                      ],
                    ],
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
