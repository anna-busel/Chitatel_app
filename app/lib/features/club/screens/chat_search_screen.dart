import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../models/chat_message.dart';
import '../services/block_service.dart';
import '../services/club_api_service.dart';

/// Поиск по чату клуба (CH4, 1.0.8).
///
/// Строка поиска и фильтры «Все / Только Анна / Фото / Голосовые». Ищет по
/// тексту и подписям к фото за весь месяц клуба (GET /chat/search). Без
/// слова работают фильтры: все сообщения Анны, все фото (сеткой), все
/// голосовые. Нажатие на результат закрывает экран и возвращает id
/// сообщения — чат прокручивает к нему и подсвечивает.
class ChatSearchScreen extends ConsumerStatefulWidget {
  const ChatSearchScreen({super.key, required this.clubMonthId});

  final String clubMonthId;

  @override
  ConsumerState<ChatSearchScreen> createState() => _ChatSearchScreenState();
}

enum _Filter { all, anna, photo, voice }

extension on _Filter {
  String get api => switch (this) {
        _Filter.all => 'all',
        _Filter.anna => 'anna',
        _Filter.photo => 'photo',
        _Filter.voice => 'voice',
      };

  String get label => switch (this) {
        _Filter.all => 'Все',
        _Filter.anna => 'Только Анна',
        _Filter.photo => 'Фото',
        _Filter.voice => 'Голосовые',
      };
}

class _ChatSearchScreenState extends ConsumerState<ChatSearchScreen> {
  final _controller = TextEditingController();
  final _scroll = ScrollController();
  Timer? _debounce;

  _Filter _filter = _Filter.all;
  List<ChatMessage> _results = const [];
  bool _hasMore = false;
  bool _loading = false;
  bool _error = false;

  /// Номер запроса: ответ устаревшего запроса (ввод продолжился) отбрасываем.
  int _seq = 0;

  String get _query => _controller.text.trim();

  bool get _canSearch => _filter != _Filter.all || _query.length >= 2;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(_onScroll);
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _controller.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (!_hasMore || _loading || !_scroll.hasClients) return;
    if (_scroll.position.extentAfter < 400) _load(more: true);
  }

  void _onQueryChanged(String _) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), () => _load());
    setState(() {});
  }

  void _setFilter(_Filter f) {
    if (_filter == f) return;
    setState(() => _filter = f);
    _load();
  }

  Future<void> _load({bool more = false}) async {
    if (!_canSearch) {
      setState(() {
        _seq++;
        _results = const [];
        _hasMore = false;
        _loading = false;
        _error = false;
      });
      return;
    }
    final seq = ++_seq;
    setState(() {
      _loading = true;
      _error = false;
      if (!more) _results = const [];
    });
    try {
      final res = await ref.read(clubApiServiceProvider).searchChat(
            clubMonthId: widget.clubMonthId,
            query: _query,
            filter: _filter.api,
            before: more && _results.isNotEmpty ? _results.last.createdAt : null,
          );
      if (!mounted || seq != _seq) return;
      final blocked = ref.read(blockedIdsProvider);
      final fresh = res.messages
          .where((m) => !m.isDeleted && !blocked.contains(m.author.id))
          .toList();
      setState(() {
        _results = more ? [..._results, ...fresh] : fresh;
        _hasMore = res.hasMore;
        _loading = false;
      });
    } catch (_) {
      if (!mounted || seq != _seq) return;
      setState(() {
        _loading = false;
        _error = true;
      });
    }
  }

  void _open(ChatMessage m) => Navigator.of(context).pop(m.id);

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      body: SafeArea(
        child: Column(
          children: [
            Container(
              color: AppColors.cardBackground,
              padding: const EdgeInsets.fromLTRB(12, 8, 4, 10),
              child: Column(
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: TextField(
                          controller: _controller,
                          autofocus: true,
                          textInputAction: TextInputAction.search,
                          onChanged: _onQueryChanged,
                          onSubmitted: (_) => _load(),
                          style: AppTypography.body,
                          decoration: InputDecoration(
                            hintText: 'Поиск по чату',
                            hintStyle: AppTypography.body.copyWith(
                              color: AppColors.textPlaceholder,
                            ),
                            prefixIcon: const Icon(
                              Icons.search,
                              color: AppColors.textSecondary,
                            ),
                            suffixIcon: _controller.text.isEmpty
                                ? null
                                : IconButton(
                                    tooltip: 'Очистить',
                                    icon: const Icon(Icons.close, size: 18),
                                    onPressed: () {
                                      _controller.clear();
                                      _onQueryChanged('');
                                    },
                                  ),
                            filled: true,
                            fillColor: AppColors.surfaceLight,
                            isDense: true,
                            contentPadding:
                                const EdgeInsets.symmetric(vertical: 10),
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(22),
                              borderSide:
                                  const BorderSide(color: AppColors.border),
                            ),
                            enabledBorder: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(22),
                              borderSide:
                                  const BorderSide(color: AppColors.border),
                            ),
                            focusedBorder: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(22),
                              borderSide: const BorderSide(
                                color: AppColors.terracotta,
                              ),
                            ),
                          ),
                        ),
                      ),
                      TextButton(
                        onPressed: () => Navigator.of(context).pop(),
                        child: Text(
                          'Отмена',
                          style: AppTypography.bodyMedium.copyWith(
                            color: AppColors.terracotta,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 10),
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      children: [
                        for (final f in _Filter.values) ...[
                          ChoiceChip(
                            label: Text(f.label),
                            selected: _filter == f,
                            onSelected: (_) => _setFilter(f),
                            showCheckmark: false,
                            selectedColor: AppColors.terracotta,
                            backgroundColor: AppColors.cardBackground,
                            side: BorderSide(
                              color: _filter == f
                                  ? AppColors.terracotta
                                  : AppColors.border,
                            ),
                            labelStyle: AppTypography.caption.copyWith(
                              color: _filter == f
                                  ? Colors.white
                                  : AppColors.textPrimary,
                              fontWeight: _filter == f
                                  ? FontWeight.w600
                                  : FontWeight.w400,
                            ),
                            shape: const StadiumBorder(),
                          ),
                          const SizedBox(width: 8),
                        ],
                      ],
                    ),
                  ),
                ],
              ),
            ),
            const Divider(height: 1, color: AppColors.border),
            Expanded(child: _buildBody()),
          ],
        ),
      ),
    );
  }

  Widget _buildBody() {
    if (!_canSearch) {
      return _Hint(
        text: 'Введите слово, чтобы найти его в чате за весь месяц клуба, '
            'или выберите «Только Анна», «Фото» или «Голосовые».',
      );
    }
    if (_results.isEmpty && _loading) {
      return const Center(
        child: CircularProgressIndicator(color: AppColors.terracotta),
      );
    }
    if (_results.isEmpty && _error) {
      return _Hint(
        text: 'Не удалось выполнить поиск. Проверьте интернет.',
        actionLabel: 'Повторить',
        onAction: _load,
      );
    }
    if (_results.isEmpty) {
      return const _Hint(text: 'Ничего не нашлось');
    }

    if (_filter == _Filter.photo) {
      return GridView.builder(
        controller: _scroll,
        padding: const EdgeInsets.only(bottom: 24),
        gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
          crossAxisCount: 3,
          crossAxisSpacing: 2,
          mainAxisSpacing: 2,
        ),
        itemCount: _results.length,
        itemBuilder: (context, i) {
          final m = _results[i];
          final url = m.imageUrl;
          return Semantics(
            button: true,
            label: 'Фото от ${m.author.name}, показать в чате',
            child: GestureDetector(
              onTap: () => _open(m),
              child: url == null || url.isEmpty
                  ? const ColoredBox(color: AppColors.beige)
                  : CachedNetworkImage(
                      imageUrl: url,
                      fit: BoxFit.cover,
                      placeholder: (_, __) =>
                          const ColoredBox(color: AppColors.beige),
                      errorWidget: (_, __, ___) =>
                          const ColoredBox(color: AppColors.beige),
                    ),
            ),
          );
        },
      );
    }

    return ListView.separated(
      controller: _scroll,
      padding: const EdgeInsets.only(bottom: 24),
      itemCount: _results.length + (_hasMore ? 1 : 0),
      separatorBuilder: (_, __) =>
          const Divider(height: 1, color: AppColors.surfaceMedium),
      itemBuilder: (context, i) {
        if (i >= _results.length) {
          return const Padding(
            padding: EdgeInsets.all(16),
            child: Center(
              child: SizedBox(
                width: 20,
                height: 20,
                child: CircularProgressIndicator(
                  strokeWidth: 2,
                  color: AppColors.terracotta,
                ),
              ),
            ),
          );
        }
        final m = _results[i];
        return _ResultTile(message: m, query: _query, onTap: () => _open(m));
      },
    );
  }
}

class _ResultTile extends StatelessWidget {
  const _ResultTile({
    required this.message,
    required this.query,
    required this.onTap,
  });

  final ChatMessage message;
  final String query;
  final VoidCallback onTap;

  static const _months = [
    'янв', 'фев', 'мар', 'апр', 'мая', 'июн',
    'июл', 'авг', 'сен', 'окт', 'ноя', 'дек',
  ];

  String _date(DateTime d) {
    final l = d.toLocal();
    return '${l.day} ${_months[l.month - 1]}';
  }

  /// Текст с подсветкой найденного слова (без учёта регистра).
  TextSpan _highlighted(String text) {
    const base = AppTypography.body;
    if (query.isEmpty) return TextSpan(text: text, style: base);
    final lower = text.toLowerCase();
    final q = query.toLowerCase();
    final spans = <TextSpan>[];
    var start = 0;
    while (true) {
      final i = lower.indexOf(q, start);
      if (i < 0) break;
      if (i > start) spans.add(TextSpan(text: text.substring(start, i)));
      spans.add(TextSpan(
        text: text.substring(i, i + q.length),
        // Подсветка совпадения — винным оттенком, как выделения в чате.
        style: TextStyle(
          backgroundColor: AppColors.terracotta.withOpacity(0.15),
          color: AppColors.terracotta,
          fontWeight: FontWeight.w600,
        ),
      ));
      start = i + q.length;
    }
    if (start < text.length) spans.add(TextSpan(text: text.substring(start)));
    return TextSpan(style: base, children: spans);
  }

  @override
  Widget build(BuildContext context) {
    final name =
        message.author.name.isNotEmpty ? message.author.name : 'Участница';
    String text;
    if (message.type == ChatMessageType.voice) {
      final sec = message.voiceDurationSec ?? 0;
      text = 'Голосовое · ${sec ~/ 60}:${(sec % 60).toString().padLeft(2, '0')}';
    } else if (message.type == ChatMessageType.image &&
        message.text.trim().isEmpty) {
      text = 'Фото';
    } else {
      text = message.text;
    }
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTypography.captionMedium.copyWith(
                      color: AppColors.terracotta,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                Text(
                  _date(message.createdAt),
                  style: AppTypography.micro.copyWith(
                    color: AppColors.textMetadata,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 3),
            Text.rich(
              _highlighted(text),
              maxLines: 4,
              overflow: TextOverflow.ellipsis,
            ),
          ],
        ),
      ),
    );
  }
}

class _Hint extends StatelessWidget {
  const _Hint({required this.text, this.actionLabel, this.onAction});

  final String text;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(32, 48, 32, 32),
      children: [
        Text(
          text,
          textAlign: TextAlign.center,
          style: AppTypography.body.copyWith(color: AppColors.textSecondary),
        ),
        if (actionLabel != null && onAction != null) ...[
          const SizedBox(height: 16),
          Center(
            child: TextButton(
              onPressed: onAction,
              child: Text(
                actionLabel!,
                style: AppTypography.bodyMedium.copyWith(
                  color: AppColors.terracotta,
                ),
              ),
            ),
          ),
        ],
      ],
    );
  }
}
