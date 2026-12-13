import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import '../../../core/constants/app_spacing.dart';
import '../../../core/network/network_error.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/models/book_model.dart';
import '../../../shared/widgets/book_cover_image.dart';
import '../../../shared/widgets/community_rules_sheet.dart';
import '../../../shared/widgets/fit_or_scroll.dart';
import '../../club/services/club_api_service.dart';
import '../../search/services/search_service.dart';
import '../providers/shelf_provider.dart';
import '../services/shelf_service.dart';

/// «Добавить книгу» на полку (G4, 13.12.2026, макет «Добавить книгу»).
///
/// Два способа (решение Гиорги 13.12):
/// - «Из разборов» — поиск по каталогу приложения (GET /api/books/search),
///   нажать на разбор → он ложится на выбранную полку (POST /api/shelf/books);
/// - «Своя книга» — любая другая книга: название, автор, фото с камеры или
///   из галереи (POST /api/shelf, multipart). Это пользовательский контент:
///   перед первой публикацией — правила сообщества (A3).
/// Разборы, которые начала слушать, попадают на полку сами (G3).
class AddShelfBookScreen extends ConsumerStatefulWidget {
  const AddShelfBookScreen({super.key, this.initialStatus});

  /// Полка, открытая в профиле, когда нажали «Добавить книгу».
  final String? initialStatus;

  @override
  ConsumerState<AddShelfBookScreen> createState() => _AddShelfBookScreenState();
}

class _AddShelfBookScreenState extends ConsumerState<AddShelfBookScreen> {
  bool _catalog = true;
  late String _status;

  // «Из разборов»
  final _searchCtrl = TextEditingController();
  Timer? _debounce;
  List<BookModel> _results = const [];
  bool _searching = false;
  String? _addingBookId;

  // «Своя книга»
  final _titleCtrl = TextEditingController();
  final _authorCtrl = TextEditingController();
  final _picker = ImagePicker();
  String? _photoPath;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _status = kShelfStatuses.contains(widget.initialStatus)
        ? widget.initialStatus!
        : 'reading';
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _searchCtrl.dispose();
    _titleCtrl.dispose();
    _authorCtrl.dispose();
    super.dispose();
  }

  void _snack(String text, {bool error = false}) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(text),
      backgroundColor: error ? AppColors.error : AppColors.textPrimary,
    ));
  }

  void _onSearchChanged(String q) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), () => _search(q));
  }

  Future<void> _search(String q) async {
    if (q.trim().isEmpty) {
      setState(() {
        _results = const [];
        _searching = false;
      });
      return;
    }
    setState(() => _searching = true);
    try {
      final books = await ref.read(searchServiceProvider).search(q);
      if (!mounted || _searchCtrl.text != q) return;
      setState(() {
        _results = books;
        _searching = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _searching = false);
      _snack(userMessageFor(e, fallback: 'Не удалось найти разборы'), error: true);
    }
  }

  Future<void> _addCatalog(BookModel book) async {
    if (_addingBookId != null) return;
    setState(() => _addingBookId = book.id);
    try {
      await ref.read(shelfProvider.notifier).addCatalogBook(book.id, _status);
      if (!mounted) return;
      _snack('«${book.title}» на полке «${shelfStatusLabel(_status)}»');
      Navigator.of(context).maybePop();
    } catch (e) {
      if (!mounted) return;
      _snack(userMessageFor(e, fallback: 'Не удалось добавить книгу'), error: true);
    } finally {
      if (mounted) setState(() => _addingBookId = null);
    }
  }

  Future<void> _pickPhoto() async {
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
                leading: const Icon(Icons.photo_library_outlined,
                    color: AppColors.terracotta),
                title: Text('Выбрать из галереи', style: AppTypography.body),
                onTap: () => Navigator.of(ctx).pop(ImageSource.gallery),
              ),
              ListTile(
                leading: const Icon(Icons.photo_camera_outlined,
                    color: AppColors.terracotta),
                title: Text('Сделать фото', style: AppTypography.body),
                onTap: () => Navigator.of(ctx).pop(ImageSource.camera),
              ),
              const SizedBox(height: 8),
            ],
          ),
        ),
      ),
    );
    if (source == null || !mounted) return;
    try {
      final picked = await _picker.pickImage(
        source: source,
        maxWidth: 1400,
        maxHeight: 1400,
        imageQuality: 85,
      );
      if (picked == null || !mounted) return;
      setState(() => _photoPath = picked.path);
    } catch (_) {
      if (!mounted) return;
      _snack('Не удалось открыть фото', error: true);
    }
  }

  Future<void> _saveOwn() async {
    final title = _titleCtrl.text.trim();
    if (title.isEmpty) {
      _snack('Укажите название книги', error: true);
      return;
    }
    if (_saving) return;
    FocusScope.of(context).unfocus();
    if (!await ensureCommunityRulesAccepted(context, ref)) return;
    if (!mounted) return;
    setState(() => _saving = true);
    try {
      await _sendOwn(title);
    } catch (e) {
      if (ClubApiService.errorCodeFromException(e) == 'UGC_RULES_REQUIRED' &&
          mounted &&
          await ensureCommunityRulesAccepted(context, ref, force: true)) {
        try {
          await _sendOwn(title);
        } catch (e2) {
          if (mounted) {
            _snack(userMessageFor(e2, fallback: 'Не удалось добавить книгу'),
                error: true);
          }
        }
      } else if (mounted) {
        _snack(userMessageFor(e, fallback: 'Не удалось добавить книгу'),
            error: true);
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _sendOwn(String title) async {
    await ref.read(shelfProvider.notifier).addOwnBook(
          title: title,
          author: _authorCtrl.text.trim(),
          status: _status,
          photoPath: _photoPath,
        );
    if (!mounted) return;
    _snack('«$title» на полке «${shelfStatusLabel(_status)}»');
    Navigator.of(context).maybePop();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.background,
        elevation: 0,
        leading: IconButton(
          icon: const Icon(Icons.arrow_back, color: AppColors.textPrimary),
          onPressed: () => Navigator.of(context).maybePop(),
        ),
        title: Text('Добавить книгу', style: AppTypography.screenTitle),
      ),
      body: SafeArea(
        top: false,
        child: GestureDetector(
          onTap: () => FocusScope.of(context).unfocus(),
          behavior: HitTestBehavior.translucent,
          child: ListView(
            keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
            padding: const EdgeInsets.fromLTRB(
              AppSpacing.screenPadding,
              8,
              AppSpacing.screenPadding,
              32,
            ),
            children: [
              _ModeSwitch(
                catalog: _catalog,
                onChanged: (v) => setState(() => _catalog = v),
              ),
              const SizedBox(height: 16),
              Text(
                'Полка',
                style: AppTypography.captionMedium.copyWith(
                  color: AppColors.textMetadata,
                ),
              ),
              const SizedBox(height: 8),
              _StatusPicker(
                value: _status,
                onChanged: (s) => setState(() => _status = s),
              ),
              const SizedBox(height: 16),
              if (_catalog) ..._catalogChildren() else ..._ownChildren(),
            ],
          ),
        ),
      ),
    );
  }

  List<Widget> _catalogChildren() {
    return [
      TextField(
        controller: _searchCtrl,
        onChanged: _onSearchChanged,
        textInputAction: TextInputAction.search,
        onSubmitted: _search,
        style: AppTypography.inputText,
        decoration: _inputDecoration('Название или автор').copyWith(
          prefixIcon: const Icon(Icons.search, color: AppColors.textSecondary),
        ),
      ),
      const SizedBox(height: 12),
      if (_searching)
        const Padding(
          padding: EdgeInsets.symmetric(vertical: 24),
          child: Center(
            child: CircularProgressIndicator(
              color: AppColors.terracotta,
              strokeWidth: 2.5,
            ),
          ),
        )
      else if (_searchCtrl.text.trim().isEmpty)
        Text(
          'Найдите разбор из приложения и нажмите на него. Разборы, которые '
          'вы начали слушать, попадают на полку сами: начали слушать, значит '
          '«Читаю», дослушали все части, значит «Прочитала».',
          style: AppTypography.caption.copyWith(color: AppColors.textMetadata, height: 1.45),
        )
      else if (_results.isEmpty)
        Text(
          'Ничего не нашлось. Если книги нет в приложении, добавьте её как свою.',
          style: AppTypography.caption.copyWith(color: AppColors.textSecondary),
        )
      else
        ..._results.map((b) => _CatalogResult(
              book: b,
              busy: _addingBookId == b.id,
              onTap: () => _addCatalog(b),
            )),
    ];
  }

  List<Widget> _ownChildren() {
    return [
      Center(
        child: InkWell(
          onTap: _pickPhoto,
          borderRadius: BorderRadius.circular(12),
          child: Container(
            width: 140,
            height: 200,
            decoration: BoxDecoration(
              color: AppColors.cardBackground,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: AppColors.textTertiary, width: 1.5),
            ),
            clipBehavior: Clip.antiAlias,
            child: _photoPath != null
                ? Image.file(File(_photoPath!), fit: BoxFit.cover)
                : Padding(
                    padding: const EdgeInsets.all(12),
                    child: FittedBox(
                      fit: BoxFit.scaleDown,
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          const Icon(Icons.photo_camera_outlined,
                              color: AppColors.terracotta, size: 30),
                          const SizedBox(height: 8),
                          Text(
                            'Фото книги',
                            style: AppTypography.smallMedium.copyWith(
                              color: AppColors.terracotta,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          Text(
                            'камера или галерея',
                            style: AppTypography.micro.copyWith(
                              color: AppColors.textMetadata,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
          ),
        ),
      ),
      if (_photoPath != null)
        Center(
          child: TextButton(
            onPressed: () => setState(() => _photoPath = null),
            child: Text(
              'Убрать фото',
              style: AppTypography.caption.copyWith(color: AppColors.textSecondary),
            ),
          ),
        ),
      const SizedBox(height: 16),
      _label('Название'),
      TextField(
        controller: _titleCtrl,
        maxLength: 200,
        textCapitalization: TextCapitalization.sentences,
        textInputAction: TextInputAction.next,
        style: AppTypography.inputText,
        decoration: _inputDecoration('Например, Норвежский лес').copyWith(counterText: ''),
      ),
      const SizedBox(height: 12),
      _label('Автор'),
      TextField(
        controller: _authorCtrl,
        maxLength: 200,
        textCapitalization: TextCapitalization.words,
        textInputAction: TextInputAction.done,
        style: AppTypography.inputText,
        decoration: _inputDecoration('Необязательно').copyWith(counterText: ''),
      ),
      const SizedBox(height: 12),
      Text(
        'Книгу и фото видят другие участницы в вашем профиле.',
        style: AppTypography.caption.copyWith(color: AppColors.textMetadata),
      ),
      const SizedBox(height: 20),
      SizedBox(
        height: 52,
        child: FilledButton(
          style: FilledButton.styleFrom(
            backgroundColor: AppColors.terracotta,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
          ),
          onPressed: _saving ? null : _saveOwn,
          child: _saving
              ? const SizedBox(
                  width: 22,
                  height: 22,
                  child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2.5),
                )
              : Text(
                  'Добавить на полку',
                  style: AppTypography.button.copyWith(color: Colors.white),
                ),
        ),
      ),
    ];
  }

  Widget _label(String text) => Padding(
        padding: const EdgeInsets.only(bottom: 6),
        child: Text(
          text,
          style: AppTypography.captionMedium.copyWith(color: AppColors.textMetadata),
        ),
      );

  InputDecoration _inputDecoration(String hint) => InputDecoration(
        hintText: hint,
        hintStyle: AppTypography.inputPlaceholder,
        filled: true,
        fillColor: AppColors.cardBackground,
        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(12),
          borderSide: const BorderSide(color: AppColors.border),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(12),
          borderSide: const BorderSide(color: AppColors.border),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(12),
          borderSide: const BorderSide(color: AppColors.terracotta),
        ),
      );
}

class _ModeSwitch extends StatelessWidget {
  const _ModeSwitch({required this.catalog, required this.onChanged});

  final bool catalog;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    Widget tab(String label, bool selected, VoidCallback onTap) => Expanded(
          child: InkWell(
            onTap: onTap,
            child: Container(
              constraints: const BoxConstraints(minHeight: 42),
              alignment: Alignment.center,
              padding: const EdgeInsets.symmetric(vertical: 8),
              decoration: BoxDecoration(
                border: Border(
                  bottom: BorderSide(
                    color: selected ? AppColors.terracotta : Colors.transparent,
                    width: 2,
                  ),
                ),
              ),
              child: Text(
                label,
                textAlign: TextAlign.center,
                style: AppTypography.bodyBold.copyWith(
                  color: selected ? AppColors.terracotta : AppColors.textMetadata,
                ),
              ),
            ),
          ),
        );
    return Container(
      decoration: const BoxDecoration(
        border: Border(bottom: BorderSide(color: AppColors.border)),
      ),
      child: Row(
        children: [
          tab('Из разборов', catalog, () => onChanged(true)),
          tab('Своя книга', !catalog, () => onChanged(false)),
        ],
      ),
    );
  }
}

class _StatusPicker extends StatelessWidget {
  const _StatusPicker({required this.value, required this.onChanged});

  final String value;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    return Wrap(
      spacing: 8,
      runSpacing: 8,
      children: [
        for (final s in kShelfStatuses)
          ChoiceChip(
            label: Text(shelfStatusLabel(s)),
            selected: s == value,
            onSelected: (_) => onChanged(s),
            showCheckmark: false,
            selectedColor: AppColors.terracotta,
            backgroundColor: AppColors.cardBackground,
            side: BorderSide(
              color: s == value ? AppColors.terracotta : AppColors.border,
            ),
            labelStyle: AppTypography.bodyMedium.copyWith(
              color: s == value ? Colors.white : AppColors.textPrimary,
            ),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
          ),
      ],
    );
  }
}

class _CatalogResult extends StatelessWidget {
  const _CatalogResult({
    required this.book,
    required this.busy,
    required this.onTap,
  });

  final BookModel book;
  final bool busy;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: busy ? null : onTap,
      borderRadius: BorderRadius.circular(12),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Row(
          children: [
            BookCoverImage(
              imageUrl: book.coverImageUrl,
              gradientColors: book.coverGradientColors,
              label: book.coverLabel,
              width: 48,
              height: 72,
              borderRadius: 6,
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    book.title,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: AppTypography.bodyMedium,
                  ),
                  if (book.author.isNotEmpty)
                    Text(
                      book.author,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTypography.caption.copyWith(color: AppColors.textSecondary),
                    ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            busy
                ? const SizedBox(
                    width: 22,
                    height: 22,
                    child: CircularProgressIndicator(
                      color: AppColors.terracotta,
                      strokeWidth: 2.5,
                    ),
                  )
                : const Icon(Icons.add_circle_outline, color: AppColors.terracotta),
          ],
        ),
      ),
    );
  }
}
