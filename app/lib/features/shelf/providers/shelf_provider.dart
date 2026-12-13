import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../services/shelf_service.dart';

/// Моя полка — одно состояние на всё приложение (G4, 13.12.2026): вкладка
/// «Профиль», «Мой профиль» и экран добавления книги видят одно и то же.
class ShelfState {
  const ShelfState({
    this.items = const [],
    this.loaded = false,
    this.failed = false,
  });

  final List<ShelfItem> items;

  /// Хотя бы раз загрузили.
  final bool loaded;

  /// Последняя загрузка не удалась (старые данные остаются на экране).
  final bool failed;

  List<ShelfItem> byStatus(String status) =>
      items.where((i) => i.status == status).toList();
}

final shelfProvider = StateNotifierProvider<ShelfNotifier, ShelfState>((ref) {
  return ShelfNotifier(ref);
});

class ShelfNotifier extends StateNotifier<ShelfState> {
  ShelfNotifier(this._ref) : super(const ShelfState());

  final Ref _ref;

  ShelfService get _service => _ref.read(shelfServiceProvider);

  Future<void> load() async {
    try {
      final items = await _service.fetchMine();
      if (!mounted) return;
      state = ShelfState(items: items, loaded: true);
    } catch (_) {
      if (!mounted) return;
      state = ShelfState(items: state.items, loaded: state.loaded, failed: true);
    }
  }

  /// Переложить на другую полку. Ошибку пробрасывает экрану.
  Future<void> setStatus(String id, String status) async {
    await _service.setStatus(id, status);
    await load();
  }

  /// Убрать с полки. Своя книга удаляется вместе с фото.
  Future<void> remove(String id) async {
    await _service.remove(id);
    await load();
  }

  Future<void> addCatalogBook(String bookId, String status) async {
    await _service.addCatalogBook(bookId, status);
    await load();
  }

  Future<void> addOwnBook({
    required String title,
    required String author,
    required String status,
    String? photoPath,
  }) async {
    await _service.addOwnBook(
      title: title,
      author: author,
      status: status,
      photoPath: photoPath,
    );
    await load();
  }
}
