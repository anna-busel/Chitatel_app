import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';
import '../../../core/network/api_endpoints.dart';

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

/// Публичная цитата в профиле (без ИИ-разбора).
class PublicQuote {
  const PublicQuote({
    required this.id,
    required this.text,
    this.author,
    this.bookTitle,
  });

  final String id;
  final String text;
  final String? author;
  final String? bookTitle;

  factory PublicQuote.fromJson(Map<String, dynamic> json) => PublicQuote(
        id: (json['id'] ?? '').toString(),
        text: (json['text'] ?? '').toString(),
        author: json['author'] as String?,
        bookTitle: json['bookTitle'] as String?,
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

  factory PublicProfile.fromJson(Map<String, dynamic> json) {
    final friendship = (json['friendship'] is Map)
        ? (json['friendship'] as Map).cast<String, dynamic>()
        : const <String, dynamic>{};
    final rawQuotes = json['quotes'] is List ? json['quotes'] as List : const [];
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
    );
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
