import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart' show compute;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image/image.dart' as img;
import '../../../core/network/api_client.dart';
import '../../../core/network/api_endpoints.dart';

/// Лента фото на Главной (UPDATES-PLAN H, 18.12.2026). Сервер: routes/feed.js.
///
///   GET    /api/feed?cursor&userId — лента по 20 (userId — фото одной участницы)
///   GET    /api/feed/stories       — истории за 24 часа, по людям
///   POST   /api/feed               — фото (photo, preview, caption, книга)
///   POST   /api/feed/:id/like      — реакция {emoji}: поставить / сменить / снять
///   DELETE /api/feed/:id           — удалить своё фото
///   POST   /api/admin/feed/:id/hide — Анна: скрыть фото
///
/// Фото два размера (решение 17.12): полное — то, что отдал image_picker
/// (до 1600 px), превью до 480 px делает приложение ([preparePhoto]) — им
/// заполняются маленькие картинки (профиль, серия), чтобы не качать полные.

class FeedAuthor {
  const FeedAuthor({
    required this.id,
    required this.name,
    this.avatarUrl,
    this.isAdmin = false,
  });

  final String id;
  final String name;
  final String? avatarUrl;
  final bool isAdmin;

  factory FeedAuthor.fromJson(Map<String, dynamic> j) {
    final avatar = (j['avatarUrl'] ?? '').toString();
    return FeedAuthor(
      id: (j['id'] ?? '').toString(),
      name: (j['name'] ?? '').toString(),
      avatarUrl: avatar.isEmpty ? null : avatar,
      isAdmin: j['isAdmin'] == true,
    );
  }
}

class FeedBook {
  const FeedBook({required this.title, this.author = '', this.bookId, this.coverUrl});

  final String? bookId;
  final String title;
  final String author;
  final String? coverUrl;

  factory FeedBook.fromJson(Map<String, dynamic> j) {
    final id = (j['bookId'] ?? '').toString();
    final cover = (j['coverUrl'] ?? '').toString();
    return FeedBook(
      bookId: id.isEmpty ? null : id,
      title: (j['title'] ?? '').toString(),
      author: (j['author'] ?? '').toString(),
      coverUrl: cover.isEmpty ? null : cover,
    );
  }
}

/// Смайлы реакций — тот же набор, что в чате клуба (`kAllowedReactions`,
/// сервер ChatMessage.ALLOWED_REACTIONS), в том же порядке.
const List<String> kFeedReactions = ['❤️', '👍', '🔥', '👏', '🥲', '🙏'];

/// Реакция под фото: смайл и сколько участниц его поставили.
class FeedReaction {
  const FeedReaction(this.emoji, this.count);
  final String emoji;
  final int count;

  static List<FeedReaction> listFrom(dynamic raw) => raw is List
      ? raw
          .whereType<Map>()
          .map((r) => FeedReaction(
                (r['emoji'] ?? '').toString(),
                r['count'] is num ? (r['count'] as num).toInt() : 0,
              ))
          .where((r) => r.emoji.isNotEmpty && r.count > 0)
          .toList()
      : const [];
}

class FeedPost {
  const FeedPost({
    required this.id,
    required this.author,
    required this.photoUrl,
    required this.previewUrl,
    required this.caption,
    required this.likeCount,
    required this.likedByMe,
    required this.isMine,
    required this.createdAt,
    this.width,
    this.height,
    this.book,
    this.myReaction,
    this.reactions = const [],
  });

  final String id;
  final FeedAuthor author;
  final String photoUrl;
  final String previewUrl;
  final int? width;
  final int? height;
  final String caption;
  final FeedBook? book;
  final int likeCount;
  final bool likedByMe;
  final bool isMine;
  final DateTime createdAt;

  /// Моя реакция (смайл) или null. Одна реакция на фото, как в чате.
  final String? myReaction;

  /// Реакции под фото в порядке [kFeedReactions]; likeCount — их сумма.
  final List<FeedReaction> reactions;

  /// Ширина / высота полного фото; не знаем — 4:5.
  double get aspectRatio {
    final w = width;
    final h = height;
    if (w == null || h == null || w <= 0 || h <= 0) return 4 / 5;
    // Как в Instagram: вертикальное не выше 4:5 (скриншот телефона не
    // занимает весь экран, середина видна), горизонтальное не шире 1.91:1.
    return (w / h).clamp(4 / 5, 1.91);
  }

  FeedPost copyWith({
    int? likeCount,
    bool? likedByMe,
    String? myReaction,
    bool clearMyReaction = false,
    List<FeedReaction>? reactions,
  }) =>
      FeedPost(
        id: id,
        author: author,
        photoUrl: photoUrl,
        previewUrl: previewUrl,
        width: width,
        height: height,
        caption: caption,
        book: book,
        likeCount: likeCount ?? this.likeCount,
        likedByMe: likedByMe ?? this.likedByMe,
        isMine: isMine,
        createdAt: createdAt,
        myReaction: clearMyReaction ? null : (myReaction ?? this.myReaction),
        reactions: reactions ?? this.reactions,
      );

  /// Как станет после нажатия на смайл (сразу на экране, до ответа сервера):
  /// тот же — снять, другой — заменить, не было — поставить.
  FeedPost withReaction(String emoji) {
    final counts = {for (final r in reactions) r.emoji: r.count};
    final old = myReaction;
    if (old != null) counts[old] = (counts[old] ?? 1) - 1;
    final removing = old == emoji;
    if (!removing) counts[emoji] = (counts[emoji] ?? 0) + 1;
    final list = [
      for (final e in kFeedReactions)
        if ((counts[e] ?? 0) > 0) FeedReaction(e, counts[e]!),
    ];
    final total = list.fold<int>(0, (sum, r) => sum + r.count);
    return copyWith(
      reactions: list,
      likeCount: total,
      likedByMe: !removing,
      myReaction: removing ? null : emoji,
      clearMyReaction: removing,
    );
  }

  static int? _intOrNull(dynamic v) => v is num ? v.toInt() : null;

  /// Сервер до 23.12 отдавал только likedByMe — тогда это ❤️.
  static String? _myReactionOf(Map<String, dynamic> j) {
    final r = (j['myReaction'] ?? '').toString();
    if (r.isNotEmpty) return r;
    return j['likedByMe'] == true ? '❤️' : null;
  }

  static List<FeedReaction> _reactionsOf(Map<String, dynamic> j) {
    if (j['reactions'] is List) return FeedReaction.listFrom(j['reactions']);
    final n = j['likeCount'] is num ? (j['likeCount'] as num).toInt() : 0;
    return n > 0 ? [FeedReaction('❤️', n)] : const [];
  }

  factory FeedPost.fromJson(Map<String, dynamic> j) {
    final photo = (j['photoUrl'] ?? '').toString();
    final preview = (j['previewUrl'] ?? '').toString();
    final author = j['author'];
    final book = j['book'];
    return FeedPost(
      id: (j['id'] ?? '').toString(),
      author: author is Map
          ? FeedAuthor.fromJson(author.cast<String, dynamic>())
          : const FeedAuthor(id: '', name: ''),
      photoUrl: photo,
      previewUrl: preview.isEmpty ? photo : preview,
      width: _intOrNull(j['width']),
      height: _intOrNull(j['height']),
      caption: (j['caption'] ?? '').toString(),
      book: book is Map ? FeedBook.fromJson(book.cast<String, dynamic>()) : null,
      likeCount: j['likeCount'] is num ? (j['likeCount'] as num).toInt() : 0,
      likedByMe: j['likedByMe'] == true,
      isMine: j['isMine'] == true,
      createdAt: DateTime.tryParse((j['createdAt'] ?? '').toString())?.toLocal() ??
          DateTime.now(),
      myReaction: _myReactionOf(j),
      reactions: _reactionsOf(j),
    );
  }
}

/// Истории одной участницы: её фото за сутки, от старых к новым.
class StoryGroup {
  const StoryGroup({
    required this.author,
    required this.posts,
    required this.isMe,
    required this.isFriend,
  });

  final FeedAuthor author;
  final List<FeedPost> posts;
  final bool isMe;

  /// Я на неё подписана — её истории идут сразу после моих (19.12.2026,
  /// было: друзья; сервер отдаёт isFollowing).
  final bool isFriend;

  factory StoryGroup.fromJson(Map<String, dynamic> j) {
    final raw = j['posts'] is List ? j['posts'] as List : const [];
    final author = j['author'];
    return StoryGroup(
      author: author is Map
          ? FeedAuthor.fromJson(author.cast<String, dynamic>())
          : const FeedAuthor(id: '', name: ''),
      posts: raw
          .whereType<Map>()
          .map((p) => FeedPost.fromJson(p.cast<String, dynamic>()))
          .toList(),
      isMe: j['isMe'] == true,
      isFriend: j['isFollowing'] == true,
    );
  }
}

class FeedPage {
  const FeedPage({required this.posts, this.nextCursor});
  final List<FeedPost> posts;
  final String? nextCursor;
}

/// Ответ публикации: пост и засчитан ли день серии (H7).
class FeedPublishResult {
  const FeedPublishResult({
    required this.post,
    required this.newlyCounted,
    required this.freezeEarned,
  });

  final FeedPost post;
  final bool newlyCounted;
  final bool freezeEarned;
}

/// Фото к отправке: полный файл, превью (может не получиться) и размер.
class PreparedPhoto {
  const PreparedPhoto({required this.path, this.preview, this.width, this.height});
  final String path;
  final Uint8List? preview;
  final int? width;
  final int? height;
}

const int _previewSide = 480;

/// Пиксели превью для отдельного isolate (только то, что можно переслать).
class _PreviewPixels {
  const _PreviewPixels(this.rgba, this.width, this.height);
  final Uint8List rgba;
  final int width;
  final int height;
}

/// RGBA → JPEG. Верхнего уровня: compute пересылает только аргумент.
Uint8List _encodePreview(_PreviewPixels p) {
  final pic = img.Image.fromBytes(
    width: p.width,
    height: p.height,
    bytes: p.rgba.buffer,
    bytesOffset: p.rgba.offsetInBytes,
    numChannels: 4,
    order: img.ChannelOrder.rgba,
  );
  return img.encodeJpg(pic, quality: 75);
}

/// Превью до 480 px и размер полного фото. Декодирует сам Flutter (быстро и с
/// учётом поворота снимка), в JPEG кодирует пакет image в отдельном isolate
/// (compute).
/// Не вышло — превью нет, сервер покажет полное фото.
Future<PreparedPhoto> preparePhoto(String path) async {
  try {
    final bytes = await File(path).readAsBytes();
    final buffer = await ui.ImmutableBuffer.fromUint8List(bytes);
    final descriptor = await ui.ImageDescriptor.encoded(buffer);
    final srcW = descriptor.width;
    final srcH = descriptor.height;
    final codec = srcW >= srcH
        ? await descriptor.instantiateCodec(targetWidth: srcW > _previewSide ? _previewSide : srcW)
        : await descriptor.instantiateCodec(targetHeight: srcH > _previewSide ? _previewSide : srcH);
    final frame = await codec.getNextFrame();
    final image = frame.image;
    final w = image.width;
    final h = image.height;
    final data = await image.toByteData(format: ui.ImageByteFormat.rawRgba);
    image.dispose();
    codec.dispose();
    descriptor.dispose();
    buffer.dispose();
    if (data == null || w <= 0 || h <= 0) return PreparedPhoto(path: path);
    final rgba = data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes);
    final jpeg = await compute(_encodePreview, _PreviewPixels(rgba, w, h));
    // Размер полного: стороны превью, умноженные на сжатие (поворот снимка
    // уже учтён в превью).
    final scale = (srcW > srcH ? srcW : srcH) / (w > h ? w : h);
    return PreparedPhoto(
      path: path,
      preview: jpeg,
      width: (w * scale).round(),
      height: (h * scale).round(),
    );
  } catch (_) {
    return PreparedPhoto(path: path);
  }
}

/// multipart для фото ленты и фото дня серии: photo, preview, width, height
/// и текстовые поля.
Future<FormData> buildPhotoForm(PreparedPhoto photo, Map<String, String> fields) async {
  final name = photo.path.split('/').last;
  return FormData.fromMap({
    ...fields,
    if (photo.width != null) 'width': '${photo.width}',
    if (photo.height != null) 'height': '${photo.height}',
    'photo': await MultipartFile.fromFile(photo.path, filename: name),
    if (photo.preview != null)
      'preview': MultipartFile.fromBytes(photo.preview!, filename: 'preview.jpg'),
  });
}

final feedServiceProvider = Provider<FeedService>((ref) {
  return FeedService(ref.watch(apiClientProvider));
});

class FeedService {
  FeedService(this._api);

  final ApiClient _api;

  Map<String, dynamic> _data(dynamic body) {
    if (body is Map && body['data'] is Map) {
      return (body['data'] as Map).cast<String, dynamic>();
    }
    return const <String, dynamic>{};
  }

  List<FeedPost> _posts(dynamic raw) => raw is List
      ? raw
          .whereType<Map>()
          .map((p) => FeedPost.fromJson(p.cast<String, dynamic>()))
          .toList()
      : const [];

  Future<FeedPage> fetchFeed({String? cursor, String? userId}) async {
    final res = await _api.dio.get(ApiEndpoints.feed, queryParameters: {
      if (cursor != null) 'cursor': cursor,
      if (userId != null) 'userId': userId,
    });
    final data = _data(res.data);
    final next = (data['nextCursor'] ?? '').toString();
    return FeedPage(posts: _posts(data['posts']), nextCursor: next.isEmpty ? null : next);
  }

  Future<List<StoryGroup>> fetchStories() async {
    final res = await _api.dio.get(ApiEndpoints.feedStories);
    final raw = _data(res.data)['stories'];
    return raw is List
        ? raw
            .whereType<Map>()
            .map((g) => StoryGroup.fromJson(g.cast<String, dynamic>()))
            .where((g) => g.posts.isNotEmpty)
            .toList()
        : const [];
  }

  /// Опубликовать фото. [bookId] — разбор из каталога, [shelfItemId] — книга
  /// с полки (одно из двух или ничего).
  Future<FeedPublishResult> publish(
    PreparedPhoto photo, {
    String caption = '',
    String? bookId,
    String? shelfItemId,
  }) async {
    final form = await buildPhotoForm(photo, {
      if (caption.trim().isNotEmpty) 'caption': caption.trim(),
      if (bookId != null) 'bookId': bookId,
      if (shelfItemId != null) 'shelfItemId': shelfItemId,
    });
    final res = await _api.dio.post(ApiEndpoints.feed, data: form);
    final data = _data(res.data);
    final post = data['post'];
    return FeedPublishResult(
      post: FeedPost.fromJson(post is Map ? post.cast<String, dynamic>() : const {}),
      newlyCounted: data['newlyCounted'] == true,
      freezeEarned: data['freezeEarned'] == true,
    );
  }

  /// Реакция смайлом (23.12.2026): тот же смайл — снять, другой — заменить.
  /// Ответ — свежие реакции фото.
  Future<({bool liked, int likeCount, String? myReaction, List<FeedReaction> reactions})>
      react(String postId, String emoji) async {
    final res = await _api.dio.post(ApiEndpoints.feedLike(postId), data: {'emoji': emoji});
    final data = _data(res.data);
    final mine = (data['myReaction'] ?? '').toString();
    return (
      liked: data['liked'] == true,
      likeCount: data['likeCount'] is num ? (data['likeCount'] as num).toInt() : 0,
      myReaction: mine.isEmpty ? null : mine,
      reactions: FeedReaction.listFrom(data['reactions']),
    );
  }

  Future<void> delete(String postId) async {
    await _api.dio.delete(ApiEndpoints.feedPost(postId));
  }

  /// Анна: скрыть фото у всех.
  Future<void> hide(String postId) async {
    await _api.dio.post(ApiEndpoints.adminFeedHide(postId));
  }
}
