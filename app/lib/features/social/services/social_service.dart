import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';
import '../../../core/network/api_endpoints.dart';
import '../../shelf/services/shelf_service.dart';

/// Профили участниц и друзья (UPDATES-PLAN F4–F7, 30.11.2026).
///
/// Сервер: GET /api/users/:id/profile, /api/friends/*,
/// PATCH /api/quotes/:id {isPublic}.

/// Участница в списке (друзья, заявки).
class SocialPerson {
  const SocialPerson({required this.id, required this.name, this.avatarUrl});

  final String id;
  final String name;
  final String? avatarUrl;

  factory SocialPerson.fromJson(Map<String, dynamic> json) => SocialPerson(
        id: (json['id'] ?? '').toString(),
        name: (json['name'] ?? '').toString(),
        avatarUrl: json['avatarUrl'] as String?,
      );
}

/// Входящая заявка в друзья.
class FriendRequestItem {
  const FriendRequestItem({required this.id, required this.from});

  final String id;
  final SocialPerson from;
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

/// Статус дружбы со мной: me | none | outgoing | incoming | friends.
class PublicProfile {
  const PublicProfile({
    required this.id,
    required this.name,
    this.avatarUrl,
    required this.bio,
    required this.isAdmin,
    required this.isMe,
    required this.friendsCount,
    required this.friendshipStatus,
    this.requestId,
    required this.quotes,
    this.city,
    this.clubSince,
    this.joinedAt,
    this.friendsPreview = const [],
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
  final int friendsCount;
  final String friendshipStatus;
  final String? requestId;
  final List<PublicQuote> quotes;

  /// Город — только если участница сама включила «Показывать в профиле».
  final String? city;

  /// Первый месяц клуба «YYYY-MM» (у Анны нет), иначе null.
  final String? clubSince;

  /// Дата регистрации — «С нами с …», если в клубе не была.
  final DateTime? joinedAt;

  /// До 3 друзей для строки под именем (сначала с фото).
  final List<SocialPerson> friendsPreview;

  /// Полка (G4, 13.12.2026) и сколько книг на «Прочитала».
  final List<ShelfItem> shelf;
  final int readCount;

  /// Серия дней чтения на сейчас (I6, 13.12.2026).
  final int streakCurrent;

  factory PublicProfile.fromJson(Map<String, dynamic> json) {
    final friendship = (json['friendship'] is Map)
        ? (json['friendship'] as Map).cast<String, dynamic>()
        : const <String, dynamic>{};
    final rawQuotes = json['quotes'] is List ? json['quotes'] as List : const [];
    final rawPreview =
        json['friendsPreview'] is List ? json['friendsPreview'] as List : const [];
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
      friendsCount: (json['friendsCount'] is num)
          ? (json['friendsCount'] as num).toInt()
          : 0,
      friendshipStatus: (friendship['status'] ?? 'none').toString(),
      requestId: friendship['requestId'] as String?,
      quotes: rawQuotes
          .whereType<Map>()
          .map((q) => PublicQuote.fromJson(q.cast<String, dynamic>()))
          .toList(),
      city: city.isEmpty ? null : city,
      clubSince: since.isEmpty ? null : since,
      joinedAt: joined is String ? DateTime.tryParse(joined) : null,
      friendsPreview: rawPreview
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

  Future<List<SocialPerson>> fetchFriends() async {
    final res = await _api.dio.get(ApiEndpoints.friends);
    final list = _data(res.data)['friends'];
    if (list is! List) return const [];
    return list
        .whereType<Map>()
        .map((m) => SocialPerson.fromJson(m.cast<String, dynamic>()))
        .toList();
  }

  Future<List<FriendRequestItem>> fetchRequests() async {
    final res = await _api.dio.get(ApiEndpoints.friendRequests);
    final list = _data(res.data)['requests'];
    if (list is! List) return const [];
    return list.whereType<Map>().map((m) {
      final from = m['from'] is Map
          ? (m['from'] as Map).cast<String, dynamic>()
          : const <String, dynamic>{};
      return FriendRequestItem(
        id: (m['id'] ?? '').toString(),
        from: SocialPerson.fromJson(from),
      );
    }).toList();
  }

  /// Отправить заявку. Возвращает статус: pending | accepted.
  Future<String> sendRequest(String userId) async {
    final res = await _api.dio.post(
      ApiEndpoints.friendRequests,
      data: {'userId': userId},
    );
    return (_data(res.data)['status'] ?? 'pending').toString();
  }

  Future<void> accept(String requestId) async {
    await _api.dio.post(ApiEndpoints.friendRequestAccept(requestId));
  }

  Future<void> decline(String requestId) async {
    await _api.dio.post(ApiEndpoints.friendRequestDecline(requestId));
  }

  /// Удалить из друзей или отозвать свою заявку.
  Future<void> remove(String userId) async {
    await _api.dio.delete(ApiEndpoints.friendRemove(userId));
  }

  /// «Показывать в профиле» у своей цитаты (F4).
  Future<void> setQuotePublic(String quoteId, bool isPublic) async {
    await _api.dio.patch(
      ApiEndpoints.quoteById(quoteId),
      data: {'isPublic': isPublic},
    );
  }
}
