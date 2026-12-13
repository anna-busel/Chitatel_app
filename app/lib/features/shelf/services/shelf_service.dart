import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';
import '../../../core/network/api_endpoints.dart';
import '../../social/services/social_service.dart';

/// Полка (UPDATES-PLAN G4, 13.12.2026). Сервер: routes/shelf.js.
///
///   GET    /api/shelf          — моя полка
///   POST   /api/shelf          — своя книга (multipart: title, author, status, photo?)
///   POST   /api/shelf/books    — разбор из каталога {bookId, status}
///   PATCH  /api/shelf/:id      — {status}
///   DELETE /api/shelf/:id      — убрать с полки
///
/// Полка другой участницы приходит в GET /api/users/:id/profile (поле shelf).

/// Полки: reading «Читаю», read «Прочитала», planned «Планирую».
const List<String> kShelfStatuses = ['reading', 'read', 'planned'];

String shelfStatusLabel(String status) => switch (status) {
      'read' => 'Прочитала',
      'planned' => 'Планирую',
      _ => 'Читаю',
    };

class ShelfItem {
  const ShelfItem({
    required this.id,
    required this.status,
    required this.title,
    required this.author,
    this.bookId,
    this.cover,
    this.photoUrl,
  });

  final String id;
  final String status;
  final String title;
  final String author;

  /// Разбор из каталога — id книги, своя книга — null.
  final String? bookId;

  /// Обложка разбора (как у цитат), у своей книги null.
  final QuoteCover? cover;

  /// Фото своей книги, если загружено.
  final String? photoUrl;

  bool get isCatalogBook => bookId != null;

  factory ShelfItem.fromJson(Map<String, dynamic> json) {
    final bookId = (json['bookId'] ?? '').toString();
    final photo = (json['photoUrl'] ?? '').toString();
    return ShelfItem(
      id: (json['id'] ?? '').toString(),
      status: kShelfStatuses.contains(json['status'])
          ? json['status'] as String
          : 'reading',
      title: (json['title'] ?? '').toString(),
      author: (json['author'] ?? '').toString(),
      bookId: bookId.isEmpty ? null : bookId,
      cover: QuoteCover.fromJson(json['cover']),
      photoUrl: photo.isEmpty ? null : photo,
    );
  }

  static List<ShelfItem> listFrom(dynamic raw) {
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((m) => ShelfItem.fromJson(m.cast<String, dynamic>()))
        .toList();
  }
}

final shelfServiceProvider = Provider<ShelfService>((ref) {
  return ShelfService(ref.watch(apiClientProvider));
});

class ShelfService {
  ShelfService(this._api);

  final ApiClient _api;

  Map<String, dynamic> _data(dynamic body) {
    if (body is Map && body['data'] is Map) {
      return (body['data'] as Map).cast<String, dynamic>();
    }
    return const <String, dynamic>{};
  }

  ShelfItem? _item(Response res) {
    final raw = _data(res.data)['item'];
    return raw is Map ? ShelfItem.fromJson(raw.cast<String, dynamic>()) : null;
  }

  Future<List<ShelfItem>> fetchMine() async {
    final res = await _api.dio.get(ApiEndpoints.shelf);
    return ShelfItem.listFrom(_data(res.data)['items']);
  }

  /// Своя книга: название, автор, полка и необязательное фото.
  Future<ShelfItem?> addOwnBook({
    required String title,
    required String author,
    required String status,
    String? photoPath,
  }) async {
    final form = FormData.fromMap({
      'title': title,
      'author': author,
      'status': status,
      if (photoPath != null)
        'photo': await MultipartFile.fromFile(
          photoPath,
          filename: photoPath.split('/').last,
        ),
    });
    final res = await _api.dio.post(ApiEndpoints.shelf, data: form);
    return _item(res);
  }

  /// Разбор из каталога приложения на выбранную полку.
  Future<ShelfItem?> addCatalogBook(String bookId, String status) async {
    final res = await _api.dio.post(
      ApiEndpoints.shelfBooks,
      data: {'bookId': bookId, 'status': status},
    );
    return _item(res);
  }

  Future<ShelfItem?> setStatus(String id, String status) async {
    final res = await _api.dio.patch(
      ApiEndpoints.shelfItem(id),
      data: {'status': status},
    );
    return _item(res);
  }

  Future<void> remove(String id) async {
    await _api.dio.delete(ApiEndpoints.shelfItem(id));
  }
}
