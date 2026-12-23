import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../../auth/providers/auth_provider.dart';
import '../services/feed_service.dart';

/// Лента и истории на Главной (UPDATES-PLAN H, 18.12.2026). Одно состояние на
/// приложение: новое фото, лайк или удаление сразу видны и в ленте, и в
/// историях. Пересоздаются при входе и выходе из аккаунта.

class FeedState {
  const FeedState({
    this.posts = const [],
    this.nextCursor,
    this.loaded = false,
    this.loading = false,
    this.loadingMore = false,
    this.failed = false,
  });

  final List<FeedPost> posts;
  final String? nextCursor;
  final bool loaded;
  final bool loading;
  final bool loadingMore;
  final bool failed;

  bool get hasMore => nextCursor != null;

  FeedState copyWith({
    List<FeedPost>? posts,
    String? nextCursor,
    bool clearCursor = false,
    bool? loaded,
    bool? loading,
    bool? loadingMore,
    bool? failed,
  }) =>
      FeedState(
        posts: posts ?? this.posts,
        nextCursor: clearCursor ? null : (nextCursor ?? this.nextCursor),
        loaded: loaded ?? this.loaded,
        loading: loading ?? this.loading,
        loadingMore: loadingMore ?? this.loadingMore,
        failed: failed ?? this.failed,
      );
}

final feedProvider = StateNotifierProvider<FeedNotifier, FeedState>((ref) {
  ref.watch(authProvider.select((s) => s.status));
  return FeedNotifier(ref);
});

class FeedNotifier extends StateNotifier<FeedState> {
  FeedNotifier(this._ref) : super(const FeedState());

  final Ref _ref;

  FeedService get _service => _ref.read(feedServiceProvider);

  /// Первая страница заново (открытие Главной, потянуть вниз).
  Future<void> refresh() async {
    if (state.loading) return;
    state = state.copyWith(loading: true, failed: false);
    try {
      final page = await _service.fetchFeed();
      if (!mounted) return;
      state = FeedState(posts: page.posts, nextCursor: page.nextCursor, loaded: true);
    } catch (_) {
      if (!mounted) return;
      state = state.copyWith(loading: false, failed: true);
    }
  }

  /// Следующая страница при прокрутке к концу ленты.
  Future<void> loadMore() async {
    final cursor = state.nextCursor;
    if (cursor == null || state.loadingMore || state.loading) return;
    state = state.copyWith(loadingMore: true);
    try {
      final page = await _service.fetchFeed(cursor: cursor);
      if (!mounted) return;
      final known = state.posts.map((p) => p.id).toSet();
      state = state.copyWith(
        posts: [...state.posts, ...page.posts.where((p) => !known.contains(p.id))],
        nextCursor: page.nextCursor,
        clearCursor: page.nextCursor == null,
        loadingMore: false,
      );
    } catch (_) {
      if (!mounted) return;
      state = state.copyWith(loadingMore: false);
    }
  }

  /// Своё новое фото — сразу наверх.
  void prepend(FeedPost post) {
    state = state.copyWith(
      posts: [post, ...state.posts.where((p) => p.id != post.id)],
      loaded: true,
    );
  }

  void _replace(FeedPost post) {
    state = state.copyWith(
      posts: [for (final p in state.posts) p.id == post.id ? post : p],
    );
  }

  /// Реакция смайлом: сразу на экране, потом сервер; ошибка — откат.
  Future<FeedPost> react(FeedPost post, String emoji) async {
    _replace(post.withReaction(emoji));
    try {
      final r = await _service.react(post.id, emoji);
      final fresh = post.copyWith(
        likedByMe: r.liked,
        likeCount: r.likeCount,
        myReaction: r.myReaction,
        clearMyReaction: r.myReaction == null,
        reactions: r.reactions,
      );
      if (mounted) _replace(fresh);
      return fresh;
    } catch (_) {
      if (mounted) _replace(post);
      rethrow;
    }
  }

  /// Убрать пост из ленты (удалила, пожаловалась, Анна скрыла).
  void removeLocal(String postId) {
    state = state.copyWith(posts: state.posts.where((p) => p.id != postId).toList());
  }

  /// Заблокировала автора — его фото пропадают сразу.
  void removeAuthor(String authorId) {
    state = state.copyWith(
      posts: state.posts.where((p) => p.author.id != authorId).toList(),
    );
  }

  /// Лайк из просмотра историй — та же карточка в ленте.
  void applyPost(FeedPost post) => _replace(post);
}

/* --------------------------------- истории --------------------------------- */

class StoriesState {
  const StoriesState({
    this.groups = const [],
    this.viewed = const {},
    this.loaded = false,
  });

  final List<StoryGroup> groups;

  /// id просмотренных фото (хранятся на телефоне).
  final Set<String> viewed;
  final bool loaded;

  bool isSeen(StoryGroup g) => g.posts.every((p) => viewed.contains(p.id));

  /// Мои — первыми; дальше непросмотренные, потом просмотренные, внутри —
  /// как прислал сервер (друзья раньше остальных).
  List<StoryGroup> get ordered {
    final mine = groups.where((g) => g.isMe);
    final others = groups.where((g) => !g.isMe).toList();
    return [
      ...mine,
      ...others.where((g) => !isSeen(g)),
      ...others.where(isSeen),
    ];
  }

  StoriesState copyWith({List<StoryGroup>? groups, Set<String>? viewed, bool? loaded}) =>
      StoriesState(
        groups: groups ?? this.groups,
        viewed: viewed ?? this.viewed,
        loaded: loaded ?? this.loaded,
      );
}

const String _viewedKey = 'feed_viewed_story_posts';
const int _viewedMax = 600;

final storiesProvider = StateNotifierProvider<StoriesNotifier, StoriesState>((ref) {
  ref.watch(authProvider.select((s) => s.status));
  return StoriesNotifier(ref);
});

class StoriesNotifier extends StateNotifier<StoriesState> {
  StoriesNotifier(this._ref) : super(const StoriesState());

  final Ref _ref;
  List<String> _viewedOrder = [];
  bool _viewedRead = false;

  Future<void> _readViewed() async {
    if (_viewedRead) return;
    _viewedRead = true;
    try {
      final prefs = await SharedPreferences.getInstance();
      _viewedOrder = prefs.getStringList(_viewedKey) ?? [];
    } catch (_) {
      _viewedOrder = [];
    }
  }

  Future<void> load() async {
    await _readViewed();
    try {
      final groups = await _ref.read(feedServiceProvider).fetchStories();
      if (!mounted) return;
      state = StoriesState(groups: groups, viewed: _viewedOrder.toSet(), loaded: true);
    } catch (_) {
      if (!mounted) return;
      state = state.copyWith(loaded: true, viewed: _viewedOrder.toSet());
    }
  }

  Future<void> markViewed(String postId) async {
    if (state.viewed.contains(postId)) return;
    _viewedOrder = [..._viewedOrder, postId];
    if (_viewedOrder.length > _viewedMax) {
      _viewedOrder = _viewedOrder.sublist(_viewedOrder.length - _viewedMax);
    }
    state = state.copyWith(viewed: {...state.viewed, postId});
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setStringList(_viewedKey, _viewedOrder);
    } catch (_) {
      // не критично: кружок снова станет непросмотренным после перезапуска
    }
  }

  /// Своё новое фото — в мои истории сразу, без запроса.
  void addMine(FeedPost post) {
    final groups = [...state.groups];
    final i = groups.indexWhere((g) => g.isMe);
    if (i >= 0) {
      final g = groups[i];
      groups[i] = StoryGroup(
        author: g.author,
        posts: [...g.posts.where((p) => p.id != post.id), post],
        isMe: true,
        isFriend: false,
      );
    } else {
      groups.insert(0, StoryGroup(author: post.author, posts: [post], isMe: true, isFriend: false));
    }
    state = state.copyWith(groups: groups, viewed: {...state.viewed, post.id});
  }

  void _mapPosts(FeedPost? Function(FeedPost p) f) {
    final groups = <StoryGroup>[];
    for (final g in state.groups) {
      final posts = <FeedPost>[];
      for (final p in g.posts) {
        final r = f(p);
        if (r != null) posts.add(r);
      }
      if (posts.isNotEmpty) {
        groups.add(StoryGroup(author: g.author, posts: posts, isMe: g.isMe, isFriend: g.isFriend));
      }
    }
    state = state.copyWith(groups: groups);
  }

  void removeLocal(String postId) => _mapPosts((p) => p.id == postId ? null : p);

  void removeAuthor(String authorId) {
    state = state.copyWith(
      groups: state.groups.where((g) => g.author.id != authorId).toList(),
    );
  }

  void applyPost(FeedPost post) => _mapPosts((p) => p.id == post.id ? post : p);
}
