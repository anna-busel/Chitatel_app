import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/network/network_error.dart';
import '../../../core/router/routes.dart';
import '../../../core/theme/app_typography.dart';
import '../../social/screens/friends_screen.dart' show SocialAvatar;
import '../feed_actions.dart';
import '../providers/feed_provider.dart';
import '../services/feed_service.dart';
import '../widgets/feed_card.dart' show FeedBookChip, FeedLikeButton, feedTimeLabel;

/// Полноэкранный просмотр историй (UPDATES-PLAN H5, 18.12.2026).
///
/// Листание по людям (свайп вбок) и по фото (тап справа — дальше, слева —
/// назад), 6 секунд на фото, удержание — пауза, свайп вниз — закрыть. Сверху
/// полоски фото, автор (тап — профиль) и «⋯» (пожаловаться, заблокировать,
/// своё — удалить, Анне — скрыть); снизу подпись, книга и «❤️ N».
class StoryViewerScreen extends ConsumerStatefulWidget {
  const StoryViewerScreen({
    super.key,
    required this.groups,
    this.initialGroup = 0,
    this.initialPostId,
    this.autoAdvance = true,
  });

  final List<StoryGroup> groups;
  final int initialGroup;

  /// false — фото открыто из ленты целиком (23.12.2026): без таймера, не
  /// закрывается само через 6 секунд.
  final bool autoAdvance;

  /// Открыть на этом фото (из профиля); иначе — с первого непросмотренного.
  final String? initialPostId;

  @override
  ConsumerState<StoryViewerScreen> createState() => _StoryViewerScreenState();
}

class _StoryViewerScreenState extends ConsumerState<StoryViewerScreen>
    with SingleTickerProviderStateMixin {
  static const _photoTime = Duration(seconds: 6);

  late List<StoryGroup> _groups;
  late final PageController _pages;
  late final AnimationController _progress;
  int _group = 0;
  int _post = 0;
  String? _loadedId;
  double _drag = 0;

  @override
  void initState() {
    super.initState();
    _groups = widget.groups.where((g) => g.posts.isNotEmpty).toList();
    _group = widget.initialGroup.clamp(0, _groups.isEmpty ? 0 : _groups.length - 1);
    final start = widget.initialPostId == null || _groups.isEmpty
        ? -1
        : _groups[_group].posts.indexWhere((p) => p.id == widget.initialPostId);
    _post = start >= 0 ? start : _firstUnseen(_group);
    _pages = PageController(initialPage: _group);
    _progress = AnimationController(vsync: this, duration: _photoTime)
      ..addStatusListener((s) {
        if (s == AnimationStatus.completed) _next();
      });
  }

  @override
  void dispose() {
    _progress.dispose();
    _pages.dispose();
    super.dispose();
  }

  /// Открыть группу с первого непросмотренного фото (все просмотрены — с начала).
  int _firstUnseen(int g) {
    if (_groups.isEmpty) return 0;
    final viewed = ref.read(storiesProvider).viewed;
    final i = _groups[g].posts.indexWhere((p) => !viewed.contains(p.id));
    return i < 0 ? 0 : i;
  }

  FeedPost? get _current {
    if (_groups.isEmpty) return null;
    final posts = _groups[_group].posts;
    if (posts.isEmpty) return null;
    return posts[_post.clamp(0, posts.length - 1)];
  }

  /// Лайки, поставленные здесь (фото из профиля может не быть ни в
  /// историях, ни в ленте).
  final Map<String, FeedPost> _liked = {};

  /// Свежая версия поста (лайк поменялся): здесь, в историях, в ленте.
  FeedPost _fresh(FeedPost p) {
    final mine = _liked[p.id];
    if (mine != null) return mine;
    for (final g in ref.read(storiesProvider).groups) {
      for (final x in g.posts) {
        if (x.id == p.id) return x;
      }
    }
    for (final x in ref.read(feedProvider).posts) {
      if (x.id == p.id) return x;
    }
    return p;
  }

  /// Сердце в историях: есть своя реакция — снять, нет — ❤️ (смайлы — в «⋯»).
  Future<void> _like(FeedPost p) async {
    final before = _fresh(p);
    final emoji = before.myReaction ?? '❤️';
    setState(() => _liked[p.id] = before.withReaction(emoji));
    try {
      final fresh = await ref.read(feedProvider.notifier).react(before, emoji);
      ref.read(storiesProvider.notifier).applyPost(fresh);
      if (mounted) setState(() => _liked[p.id] = fresh);
    } catch (e) {
      if (!mounted) return;
      setState(() => _liked[p.id] = before);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(userMessageFor(e, fallback: 'Не удалось поставить реакцию')),
      ));
    }
  }

  void _onShown(FeedPost post) {
    if (_loadedId == post.id) return;
    _loadedId = post.id;
    ref.read(storiesProvider.notifier).markViewed(post.id);
    _progress.reset();
    _play();
  }

  void _play() {
    if (widget.autoAdvance) _progress.forward();
  }

  void _close() {
    if (mounted) Navigator.of(context).maybePop();
  }

  void _goGroup(int g) {
    if (g < 0 || g >= _groups.length) {
      _close();
      return;
    }
    _pages.animateToPage(g, duration: const Duration(milliseconds: 260), curve: Curves.easeOut);
  }

  void _next() {
    _progress.reset();
    final posts = _groups[_group].posts;
    if (_post < posts.length - 1) {
      setState(() => _post += 1);
    } else {
      _goGroup(_group + 1);
    }
  }

  void _prev() {
    _progress.reset();
    if (_post > 0) {
      setState(() => _post -= 1);
    } else if (_group > 0) {
      _goGroup(_group - 1);
    } else {
      setState(() => _loadedId = null);
    }
  }

  /// Фото пропало (удалила, пожаловалась, заблокировала, скрыла) — убрать из
  /// показа и идти дальше.
  void _dropCurrent({bool wholeAuthor = false}) {
    final post = _current;
    if (post == null) return;
    setState(() {
      if (wholeAuthor) {
        _groups = _groups.where((g) => g.author.id != post.author.id).toList();
        _post = 0;
      } else {
        final g = _groups[_group];
        final left = g.posts.where((p) => p.id != post.id).toList();
        _groups = [
          for (var i = 0; i < _groups.length; i++)
            if (i != _group)
              _groups[i]
            else if (left.isNotEmpty)
              StoryGroup(author: g.author, posts: left, isMe: g.isMe, isFriend: g.isFriend),
        ];
        if (left.isEmpty) {
          _post = 0;
        } else if (_post >= left.length) {
          _post = left.length - 1;
        }
      }
      if (_group >= _groups.length) _group = _groups.length - 1;
      _loadedId = null;
    });
    if (_groups.isEmpty) {
      _close();
    } else if (_pages.hasClients) {
      _pages.jumpToPage(_group);
    }
  }

  Future<void> _menu(FeedPost post) async {
    _progress.stop();
    final gone = await showFeedPostMenu(context, ref, post);
    if (!mounted) return;
    if (gone) {
      final blocked = !ref.read(storiesProvider).groups.any((g) => g.author.id == post.author.id) &&
          !post.isMine;
      _dropCurrent(wholeAuthor: blocked);
    } else {
      // Могла поставить смайл в меню — свежая реакция в ленте и историях.
      setState(() => _liked.remove(post.id));
      _play();
    }
  }

  @override
  Widget build(BuildContext context) {
    ref.watch(storiesProvider);
    ref.watch(feedProvider);
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
        backgroundColor: Colors.black,
        body: _groups.isEmpty
            ? const SizedBox.shrink()
            : GestureDetector(
                onVerticalDragUpdate: (d) => _drag += d.delta.dy,
                onVerticalDragEnd: (d) {
                  if (_drag > 120 || (d.primaryVelocity ?? 0) > 700) _close();
                  _drag = 0;
                },
                child: PageView.builder(
                  controller: _pages,
                  itemCount: _groups.length,
                  onPageChanged: (g) {
                    _progress.reset();
                    setState(() {
                      _group = g;
                      _post = _firstUnseen(g);
                      _loadedId = null;
                    });
                  },
                  itemBuilder: (context, g) {
                    final group = _groups[g];
                    final index = g == _group ? _post.clamp(0, group.posts.length - 1) : 0;
                    return _StoryPage(
                      group: group,
                      index: index,
                      showBars: widget.autoAdvance,
                      active: g == _group,
                      progress: _progress,
                      fresh: _fresh,
                      onShown: _onShown,
                      onNext: _next,
                      onPrev: _prev,
                      onPause: () => _progress.stop(),
                      onResume: () {
                        if (_loadedId != null) _play();
                      },
                      onClose: _close,
                      onMenu: _menu,
                      onLike: _like,
                      onAuthor: (id) {
                        _progress.stop();
                        context.push(Routes.userProfile(id)).then((_) {
                          if (mounted) _play();
                        });
                      },
                    );
                  },
                ),
              ),
      ),
    );
  }
}

class _StoryPage extends StatelessWidget {
  const _StoryPage({
    required this.group,
    required this.index,
    required this.active,
    required this.progress,
    required this.fresh,
    required this.onShown,
    required this.onNext,
    required this.onPrev,
    required this.onPause,
    required this.onResume,
    required this.onClose,
    required this.onMenu,
    required this.onLike,
    required this.onAuthor,
    this.showBars = true,
  });

  final StoryGroup group;
  final int index;

  /// Полоски таймера сверху; нет — фото открыто из ленты.
  final bool showBars;
  final bool active;
  final AnimationController progress;
  final FeedPost Function(FeedPost) fresh;
  final void Function(FeedPost) onShown;
  final VoidCallback onNext;
  final VoidCallback onPrev;
  final VoidCallback onPause;
  final VoidCallback onResume;
  final VoidCallback onClose;
  final void Function(FeedPost) onMenu;
  final void Function(FeedPost) onLike;
  final void Function(String) onAuthor;

  @override
  Widget build(BuildContext context) {
    final post = fresh(group.posts[index]);
    final name = group.isMe ? 'Вы' : (group.author.name.isEmpty ? 'Участница' : group.author.name);
    return Stack(
      fit: StackFit.expand,
      children: [
        CachedNetworkImage(
          imageUrl: post.photoUrl,
          fit: BoxFit.contain,
          placeholder: (_, __) => const Center(
            child: CircularProgressIndicator(color: Colors.white54, strokeWidth: 2),
          ),
          errorWidget: (_, __, ___) {
            if (active) WidgetsBinding.instance.addPostFrameCallback((_) => onShown(post));
            return const Center(child: Icon(Icons.broken_image_outlined, color: Colors.white54));
          },
          imageBuilder: (_, provider) {
            if (active) WidgetsBinding.instance.addPostFrameCallback((_) => onShown(post));
            return Image(image: provider, fit: BoxFit.contain);
          },
        ),
        // Тап слева — назад, справа — дальше; удержание — пауза.
        Row(
          children: [
            Expanded(
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: onPrev,
                onLongPressStart: (_) => onPause(),
                onLongPressEnd: (_) => onResume(),
              ),
            ),
            Expanded(
              flex: 2,
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: onNext,
                onLongPressStart: (_) => onPause(),
                onLongPressEnd: (_) => onResume(),
              ),
            ),
          ],
        ),
        // Затемнение сверху и снизу — чтобы читались подписи.
        const Positioned(
          left: 0,
          right: 0,
          top: 0,
          height: 140,
          child: IgnorePointer(
            child: DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: [Color(0x99000000), Color(0x00000000)],
                ),
              ),
            ),
          ),
        ),
        const Positioned(
          left: 0,
          right: 0,
          bottom: 0,
          height: 220,
          child: IgnorePointer(
            child: DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.bottomCenter,
                  end: Alignment.topCenter,
                  colors: [Color(0xB3000000), Color(0x00000000)],
                ),
              ),
            ),
          ),
        ),
        SafeArea(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (showBars)
              Padding(
                padding: const EdgeInsets.fromLTRB(8, 8, 8, 0),
                child: Row(
                  children: [
                    for (var i = 0; i < group.posts.length; i++)
                      Expanded(
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 2),
                          child: ClipRRect(
                            borderRadius: BorderRadius.circular(2),
                            child: SizedBox(
                              height: 3,
                              child: i < index
                                  ? const ColoredBox(color: Colors.white)
                                  : i > index || !active
                                      ? const ColoredBox(color: Colors.white38)
                                      : AnimatedBuilder(
                                          animation: progress,
                                          builder: (_, __) => LinearProgressIndicator(
                                            value: progress.value,
                                            backgroundColor: Colors.white38,
                                            valueColor:
                                                const AlwaysStoppedAnimation(Colors.white),
                                          ),
                                        ),
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 8, 4, 0),
                child: Row(
                  children: [
                    Expanded(
                      child: GestureDetector(
                        onTap: group.author.id.isEmpty ? null : () => onAuthor(group.author.id),
                        child: Row(
                          children: [
                            SocialAvatar(
                              name: group.author.name,
                              avatarUrl: group.author.avatarUrl,
                              size: 34,
                            ),
                            const SizedBox(width: 10),
                            Flexible(
                              child: Text(
                                name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: AppTypography.bodyMedium.copyWith(color: Colors.white),
                              ),
                            ),
                            const SizedBox(width: 8),
                            Text(
                              feedTimeLabel(post.createdAt),
                              style: AppTypography.small.copyWith(color: Colors.white70),
                            ),
                          ],
                        ),
                      ),
                    ),
                    IconButton(
                      tooltip: 'Ещё',
                      icon: const Icon(Icons.more_horiz, color: Colors.white),
                      onPressed: () => onMenu(post),
                    ),
                    IconButton(
                      tooltip: 'Закрыть',
                      icon: const Icon(Icons.close, color: Colors.white),
                      onPressed: onClose,
                    ),
                  ],
                ),
              ),
              const Spacer(),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 8, 12),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (post.caption.isNotEmpty)
                            ConstrainedBox(
                              constraints: BoxConstraints(
                                maxHeight: MediaQuery.sizeOf(context).height * 0.3,
                              ),
                              child: SingleChildScrollView(
                                child: Text(
                                  post.caption,
                                  style: AppTypography.body.copyWith(color: Colors.white),
                                ),
                              ),
                            ),
                          if (post.book != null) ...[
                            const SizedBox(height: 8),
                            FeedBookChip(book: post.book!, light: true),
                          ],
                        ],
                      ),
                    ),
                    FeedLikeButton(post: post, light: true, onTap: () => onLike(post)),
                  ],
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}
