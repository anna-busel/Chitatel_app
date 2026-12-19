import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';
import '../../../core/network/api_endpoints.dart';
import '../../shelf/services/shelf_service.dart';

/// Профили участниц и подписки (UPDATES-PLAN F4–F7, 30.11.2026; с 19.12.2026
/// подписки, как в Instagram, вместо взаимных друзей).
///
/// Сервер: GET /api/users/:id/profile, /api/follows/*,
/// PATCH /api/quotes/:id {isPublic}.

/// Участница в списке (подписчики, подписки, превью в профиле).
class SocialPerson {
  const SocialPerson({
    required this.id,
    required this.name,
    this.avatarUrl,
    this.isMe = false,
    this.iFollow = false,
    this.followsMe = false,
  });

  final String id;
  final String name;
  final String? avatarUrl;

  /// Это я (в чужом списке подписчиков).
  final bool isMe;

  /// Я на неё подписана.
  final bool iFollow;

  /// Она подписана на меня.
  final bool followsMe;

  factory SocialPerson.fromJson(Map<String, dynamic> json) => SocialPerson(
        id: (json['id'] ?? '').toString(),
        name: (json['name'] ?? '').toString(),
        avatarUrl: json['avatarUrl'] as String?,
        isMe: json['isMe'] == true,
        iFollow: json['iFollow'] == true,
        followsMe: json['followsMe'] == true,
      );

  SocialPerson copyWith({bool? iFollow, bool? followsMe}) => SocialPerson(
        id: id,
        name: name,
        avatarUrl: avatarUrl,
        isMe: isMe,
        iFollow: iFollow ?? this.iFollow,
        followsMe: followsMe ?? this.followsMe,
      );
}

/// Страница списка подписчиков или подписок.
class FollowPage {
  const FollowPage({required this.people, this.nextCursor});

  final List<SocialPerson> people;
  final String? nextCursor;
}

/// Подписаны ли мы друг на друга (ответ сервера на подписку и отписку).
class FollowState {
  const FollowState({required this.iFollow, required this.followsMe});

  final bool iFollow;
  final bool followsMe;
}

/// Мои подписчики и подписки (числа) — для вкладки «Профиль».
class FollowCounts {
  const FollowCounts({required this.followers, required this.following});

  final int followers;
  final int following;
}

/// Обложка книги каталога у цитаты (05.12.2026): те же поля, что у книги,
/// рисуется через BookCoverImage.
class QuoteCover {
  const QuoteCover({
    required this.imageUrl,
    required this.gradientColors,
    required this.label,
  });

  final String imageUrl;
  final List<String> gradientColors;
  final String label;

  static QuoteCover? fromJson(dynamic raw) {
    if (raw is! Map) return null;
    final colors = raw['gradientColors'] is List
        ? (raw['gradientColors'] as List).map((c) => c.toString()).toList()
        : const <String>[];
    return QuoteCover(
      imageUrl: (raw['imageUrl'] ?? '').toString(),
      gradientColors:
          colors.length >= 2 ? colors : const ['#1A0E08', '#3A2018'],
      label: (raw['label'] ?? '').toString(),
    );
  }
}

/// Публичная цитата в профиле (без ИИ-разбора).
class PublicQuote {
  const PublicQuote({
    required this.id,
    required this.text,
    this.author,
    this.bookTitle,
    this.cover,
  });

  final String id;
  final String text;
  final String? author;
  final String? bookTitle;

  /// Обложка, если цитата из книги каталога (05.12.2026), иначе null.
  final QuoteCover? cover;

  factory PublicQuote.fromJson(Map<String, dynamic> json) => PublicQuote(
        id: (json['id'] ?? '').toString(),
        text: (json['text'] ?? '').toString(),
        author: json['author'] as String?,
        bookTitle: json['bookTitle'] as String?,
        cover: QuoteCover.fromJson(json['cover']),
      );
}

/// Профиль участницы. Подписки (19.12.2026): сколько у неё подписчиков и
/// подписок, подписана ли я на неё и она на меня.
class PublicProfile {
  const PublicProfile({
    required this.id,
    required this.name,
    this.avatarUrl,
    required this.bio,
    required this.isAdmin,
    required this.isMe,
    required this.followersCount,
    required this.followingCount,
    required this.iFollow,
    required this.followsMe,
    required this.quotes,
    this.city,
    this.clubSince,
    this.joinedAt,
    this.followersPreview = const [],
    this.shelf = const [],
    this.readCount = 0,
    this.streakCurrent = 0,
  });

  final String id;
  final String name;
  final String? avatarUrl;
  final String bio;
  final bool isAdmin;
  final bool isMe;
  final int followersCount;
  final int followingCount;
  final bool iFollow;
  final bool followsMe;
  final List<PublicQuote> quotes;

  /// Город — только если участница сама включила «Показывать в профиле».
  final String? city;

  /// Первый месяц клуба «YYYY-MM» (у Анны нет), иначе null.
  final String? clubSince;

  /// Дата регистрации — «С нами с …», если в клубе не была.
  final DateTime? joinedAt;

  /// До 3 подписчиков для строки под именем (сначала с фото).
  final List<SocialPerson> followersPreview;

  /// Полка (G4, 13.12.2026) и сколько книг на «Прочитала».
  final List<ShelfItem> shelf;
  final int readCount;

  /// Серия дней чтения на сейчас (I6, 13.12.2026).
  final int streakCurrent;

  factory PublicProfile.fromJson(Map<String, dynamic> json) {
    final rawQuotes = json['quotes'] is List ? json['quotes'] as List : const [];
    final rawPreview = json['followersPreview'] is List
        ? json['followersPreview'] as List
        : const [];
    int count(String key) =>
        (json[key] is num) ? (json[key] as num).toInt() : 0;
    final joined = json['joinedAt'];
    final city = (json['city'] ?? '').toString().trim();
    final since = (json['clubSince'] ?? '').toString();
    return PublicProfile(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
      avatarUrl: json['avatarUrl'] as String?,
      bio: (json['bio'] ?? '').toString(),
      isAdmin: json['isAdmin'] == true,
      isMe: json['isMe'] == true,
      followersCount: count('followersCount'),
      followingCount: count('followingCount'),
      iFollow: json['iFollow'] == true,
      followsMe: json['followsMe'] == true,
      quotes: rawQuotes
          .whereType<Map>()
          .map((q) => PublicQuote.fromJson(q.cast<String, dynamic>()))
          .toList(),
      city: city.isEmpty ? null : city,
      clubSince: since.isEmpty ? null : since,
      joinedAt: joined is String ? DateTime.tryParse(joined) : null,
      followersPreview: rawPreview
          .whereType<Map>()
          .map((m) => SocialPerson.fromJson(m.cast<String, dynamic>()))
          .toList(),
      shelf: ShelfItem.listFrom(json['shelf']),
      readCount: (json['readCount'] is num)
          ? (json['readCount'] as num).toInt()
          : 0,
      streakCurrent: (json['streakCurrent'] is num)
          ? (json['streakCurrent'] as num).toInt()
          : 0,
    );
  }

  /// Строка под именем: «Тбилиси · В клубе с июля 2026» (05.12.2026).
  /// Клуб — если был в клубе, иначе «С нами с …» по дате регистрации.
  String get metaLine {
    final parts = <String>[];
    if (city != null) parts.add(city!);
    final since = _parseMonth(clubSince);
    if (since != null) {
      parts.add('В клубе с ${_monthYear(since.$1, since.$2)}');
    } else if (joinedAt != null) {
      final d = joinedAt!.toLocal();
      parts.add('С нами с ${_monthYear(d.year, d.month)}');
    }
    return parts.join(' · ');
  }

  static (int, int)? _parseMonth(String? v) {
    if (v == null) return null;
    final m = RegExp(r'^(\d{4})-(\d{1,2})$').firstMatch(v);
    if (m == null) return null;
    final month = int.parse(m.group(2)!);
    if (month < 1 || month > 12) return null;
    return (int.parse(m.group(1)!), month);
  }

  static String _monthYear(int year, int month) {
    const names = [
      'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
      'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
    ];
    return '${names[month - 1]} $year';
  }
}

final socialServiceProvider = Provider<SocialService>((ref) {
  return SocialService(ref.watch(apiClientProvider));
});

class SocialService {
  SocialService(this._api);

  final ApiClient _api;

  Map<String, dynamic> _data(dynamic body) {
    if (body is Map && body['data'] is Map) {
      return (body['data'] as Map).cast<String, dynamic>();
    }
    return const <String, dynamic>{};
  }

  Future<PublicProfile> fetchProfile(String userId) async {
    final res = await _api.dio.get(ApiEndpoints.userProfile(userId));
    final profile = _data(res.data)['profile'];
    return PublicProfile.fromJson(
      profile is Map ? profile.cast<String, dynamic>() : const {},
    );
  }

  FollowState _state(dynamic body) {
    final d = _data(body);
    return FollowState(
      iFollow: d['iFollow'] == true,
      followsMe: d['followsMe'] == true,
    );
  }

  /// Мои подписчики и подписки (числа).
  Future<FollowCounts> fetchCounts() async {
    final res = await _api.dio.get(ApiEndpoints.followCounts);
    final d = _data(res.data);
    int n(String k) => (d[k] is num) ? (d[k] as num).toInt() : 0;
    return FollowCounts(
      followers: n('followersCount'),
      following: n('followingCount'),
    );
  }

  /// Подписчики (following: false) или подписки (following: true) участницы.
  Future<FollowPage> fetchFollowList(
    String userId, {
    required bool following,
    String? cursor,
  }) async {
    final res = await _api.dio.get(
      ApiEndpoints.followList(userId, following: following),
      queryParameters: {if (cursor != null) 'cursor': cursor},
    );
    final d = _data(res.data);
    final list = d['people'] is List ? d['people'] as List : const [];
    return FollowPage(
      people: list
          .whereType<Map>()
          .map((m) => SocialPerson.fromJson(m.cast<String, dynamic>()))
          .toList(),
      nextCursor: d['nextCursor'] as String?,
    );
  }

  /// Подписаться.
  Future<FollowState> follow(String userId) async {
    final res = await _api.dio.post(
      ApiEndpoints.follows,
      data: {'userId': userId},
    );
    return _state(res.data);
  }

  /// Отписаться.
  Future<FollowState> unfollow(String userId) async {
    final res = await _api.dio.delete(ApiEndpoints.followUser(userId));
    return _state(res.data);
  }

  /// Убрать участницу из своих подписчиков.
  Future<FollowState> removeFollower(String userId) async {
    final res = await _api.dio.delete(ApiEndpoints.followerRemove(userId));
    return _state(res.data);
  }

  /// «Показывать в профиле» у своей цитаты (F4).
  Future<void> setQuotePublic(String quoteId, bool isPublic) async {
    await _api.dio.patch(
      ApiEndpoints.quoteById(quoteId),
      data: {'isPublic': isPublic},
    );
  }
}
